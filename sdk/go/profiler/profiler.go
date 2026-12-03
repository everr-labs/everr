// Package profiler continuously profiles a Go program and exports the
// profiles as OTLP profiles over HTTP.
//
// Every interval it collects a CPU profile (unless Config.DisableCPU is set)
// and a heap profile and posts them to the collector's
// /v1development/profiles endpoint:
//
//   - CPU: cpu/nanoseconds and samples/count for the interval.
//   - Heap: inuse_space/bytes and inuse_objects/count, a snapshot of live
//     memory as of the last GC, and alloc_space/bytes and alloc_objects/count,
//     what was allocated during the interval.
//
// Goroutine labels set with pprof.Do or pprof.SetGoroutineLabels become
// sample attributes. Wrap the tracer provider with TracerProvider to link CPU
// samples to the span that was active when they were taken.
package profiler

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"runtime/pprof"
	"strings"
	"sync"
	"time"

	"github.com/google/pprof/profile"
	"github.com/grafana/pyroscope-go/godeltaprof"
	"go.opentelemetry.io/otel"
	"google.golang.org/protobuf/proto"
)

const (
	scopeName = "github.com/everr-labs/everr/sdk/go/profiler"
	version   = "0.1.0"

	defaultInterval = 15 * time.Second
	profilesPath    = "/v1development/profiles"
)

// Config configures the profiler. Unset fields fall back to the standard
// OpenTelemetry environment variables.
type Config struct {
	// Endpoint is the host and port profiles are sent to, such as
	// "ingest.example.com:443", with no scheme or path, in the shape of the
	// OTel Go exporters' WithEndpoint. Profiles go to /v1development/profiles
	// over HTTPS, or HTTP when Insecure is set. Unlike WithEndpoint, it takes
	// nothing from the environment: the scheme and path never come from
	// OTEL_EXPORTER_OTLP_ENDPOINT. Set Endpoint or EndpointURL, not both. When
	// neither is set, OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT is used as is, or
	// OTEL_EXPORTER_OTLP_ENDPOINT with /v1development/profiles appended.
	Endpoint string
	// EndpointURL is the full URL profiles are posted to, such as
	// "https://ingest.example.com/v1development/profiles", in the shape of the
	// OTel Go exporters' WithEndpointURL. Its path is used as is.
	EndpointURL string
	// Insecure sends to Endpoint over HTTP instead of HTTPS. URLs, from
	// EndpointURL or the environment, carry their own scheme.
	Insecure bool
	// Headers are sent with every export, for example
	// {"Authorization": "Bearer <ingest-key>"}. Merged over
	// OTEL_EXPORTER_OTLP_HEADERS and OTEL_EXPORTER_OTLP_PROFILES_HEADERS.
	Headers map[string]string
	// ServiceName sets service.name. Defaults to OTEL_SERVICE_NAME.
	ServiceName string
	// ResourceAttributes describe the process, such as
	// deployment.environment.name and service.version. Merged over
	// OTEL_RESOURCE_ATTRIBUTES.
	ResourceAttributes map[string]string
	// DisableCPU turns off CPU profiling and sends heap profiles only. Go
	// allows one CPU profile per process and the profiler holds it almost all
	// the time, so set this to leave it free for /debug/pprof/profile or
	// another CPU profiler.
	DisableCPU bool
	// Interval is how often profiles are collected and exported. Defaults to 15s.
	Interval time.Duration
	// HTTPClient sends the exports. Defaults to a client with a 10s timeout.
	HTTPClient *http.Client
}

// Profiler is a running profiler. Stop it before the process exits to export
// the last interval.
type Profiler struct {
	cfg      resolved
	heap     *godeltaprof.HeapProfiler
	cpu      bytes.Buffer
	cpuOn    bool
	start    time.Time
	ctx      context.Context
	cancel   context.CancelFunc
	stop     chan struct{}
	done     chan struct{}
	stopOnce sync.Once
}

type resolved struct {
	endpoint string
	headers  map[string]string
	resource map[string]string
	interval time.Duration
	client   *http.Client
	cpu      bool
}

// Start begins profiling. It fails when no endpoint is configured or the
// endpoint is invalid. When OTEL_SDK_DISABLED is true, it returns a profiler
// that does nothing.
func Start(cfg Config) (*Profiler, error) {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("OTEL_SDK_DISABLED")), "true") {
		p := &Profiler{stop: make(chan struct{}), done: make(chan struct{}), cancel: func() {}}
		close(p.done)
		return p, nil
	}
	r, err := resolve(cfg)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	p := &Profiler{
		cfg:    r,
		heap:   godeltaprof.NewHeapProfiler(),
		ctx:    ctx,
		cancel: cancel,
		stop:   make(chan struct{}),
		done:   make(chan struct{}),
		start:  time.Now(),
	}
	// Allocations made before Start would otherwise land in the first interval.
	_ = p.heap.Profile(io.Discard)
	p.startCPU()
	go p.run()
	return p, nil
}

// Stop stops profiling and exports what was collected since the last export.
// When ctx ends first, Stop cancels the exports in flight and returns
// ctx.Err() without waiting for them. The CPU profile is released once the
// cancelled export returns, which is right away unless a custom HTTPClient
// ignores the request context.
func (p *Profiler) Stop(ctx context.Context) error {
	p.stopOnce.Do(func() { close(p.stop) })
	select {
	case <-p.done:
		return nil
	case <-ctx.Done():
		p.cancel()
		return ctx.Err()
	}
}

func (p *Profiler) run() {
	defer close(p.done)
	defer p.cancel()
	ticker := time.NewTicker(p.cfg.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			p.flush(true)
		case <-p.stop:
			p.flush(false)
			return
		}
	}
}

// startCPU fails when something else, such as a /debug/pprof/profile request,
// already holds the process's one CPU profile. That interval then has no CPU
// profile and the next one tries again.
func (p *Profiler) startCPU() {
	if !p.cfg.cpu {
		return
	}
	p.cpu.Reset()
	p.cpuOn = pprof.StartCPUProfile(&p.cpu) == nil
}

func (p *Profiler) flush(restart bool) {
	end := time.Now()
	w := window{start: p.start, duration: end.Sub(p.start)}
	p.start = end

	var profiles []*profile.Profile
	if p.cpuOn {
		pprof.StopCPUProfile()
		if cpu, err := profile.Parse(&p.cpu); err == nil {
			profiles = append(profiles, cpu)
		} else {
			otel.Handle(fmt.Errorf("profiler: parse CPU profile: %w", err))
		}
	}
	if restart {
		p.startCPU()
	}

	var heap bytes.Buffer
	if err := p.heap.Profile(&heap); err == nil {
		if h, err := profile.Parse(&heap); err == nil {
			profiles = append(profiles, h)
		} else {
			otel.Handle(fmt.Errorf("profiler: parse heap profile: %w", err))
		}
	} else {
		otel.Handle(fmt.Errorf("profiler: heap profile: %w", err))
	}

	if len(profiles) == 0 {
		return
	}
	p.send(profiles, w)
}

// send recovers from a panic, so a bug in conversion or export costs one
// interval instead of crashing the process being profiled. The CPU profile is
// already stopped and restarted by then, so the next interval starts clean.
func (p *Profiler) send(profiles []*profile.Profile, w window) {
	defer func() {
		if r := recover(); r != nil {
			otel.Handle(fmt.Errorf("profiler: panic: %v\n%s", r, debug.Stack()))
		}
	}()
	if err := p.export(toOTLP(profiles, w, p.cfg.resource)); err != nil {
		otel.Handle(fmt.Errorf("profiler: export: %w", err))
	}
}

func (p *Profiler) export(request proto.Message) error {
	body, err := proto.Marshal(request)
	if err != nil {
		return err
	}
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write(body)
	if err := zw.Close(); err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(p.ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.cfg.endpoint, &gz)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-protobuf")
	req.Header.Set("Content-Encoding", "gzip")
	for k, v := range p.cfg.headers {
		req.Header.Set(k, v)
	}
	resp, err := p.cfg.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("%s: %s", resp.Status, strings.TrimSpace(string(msg)))
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return nil
}

func resolve(cfg Config) (resolved, error) {
	endpoint, err := resolveEndpoint(cfg)
	if err != nil {
		return resolved{}, err
	}

	headers := parseList(os.Getenv("OTEL_EXPORTER_OTLP_HEADERS"))
	for k, v := range parseList(os.Getenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS")) {
		headers[k] = v
	}
	for k, v := range cfg.Headers {
		headers[k] = v
	}

	resource := parseList(os.Getenv("OTEL_RESOURCE_ATTRIBUTES"))
	for k, v := range cfg.ResourceAttributes {
		resource[k] = v
	}
	if name := firstNonEmpty(cfg.ServiceName, os.Getenv("OTEL_SERVICE_NAME")); name != "" {
		resource["service.name"] = name
	}
	if resource["service.name"] == "" {
		resource["service.name"] = "unknown_service:" + executableName()
	}
	if resource["service.instance.id"] == "" {
		resource["service.instance.id"] = newInstanceID()
	}
	resource["process.runtime.name"] = "go"
	resource["process.runtime.version"] = runtime.Version()
	resource["telemetry.sdk.language"] = "go"

	interval := cfg.Interval
	if interval <= 0 {
		interval = defaultInterval
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return resolved{endpoint: endpoint, headers: headers, resource: resource, interval: interval, client: client, cpu: !cfg.DisableCPU}, nil
}

// resolveEndpoint follows the OTel Go OTLP/HTTP exporters: Endpoint is a
// host and port, EndpointURL and OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT are used
// as is, and OTEL_EXPORTER_OTLP_ENDPOINT is a base URL for the signal path.
func resolveEndpoint(cfg Config) (string, error) {
	switch {
	case cfg.Endpoint != "" && cfg.EndpointURL != "":
		return "", errors.New("profiler: set Config.Endpoint or Config.EndpointURL, not both")
	case cfg.Endpoint != "":
		scheme := "https"
		if cfg.Insecure {
			scheme = "http"
		}
		u, err := url.Parse(scheme + "://" + cfg.Endpoint + profilesPath)
		// A scheme, path or query in Endpoint leaves a different host, and
		// url.Parse rejects spaces and ports that are not numbers.
		if err != nil || u.Host != cfg.Endpoint || u.Hostname() == "" || u.Path != profilesPath {
			return "", fmt.Errorf("profiler: Config.Endpoint %q must be a host and port, such as ingest.example.com:443; set Config.EndpointURL for a URL", cfg.Endpoint)
		}
		return u.String(), nil
	case cfg.EndpointURL != "":
		return endpointURL("Config.EndpointURL", cfg.EndpointURL, false)
	}
	if v := os.Getenv("OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT"); v != "" {
		return endpointURL("OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT", v, false)
	}
	if v := os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"); v != "" {
		return endpointURL("OTEL_EXPORTER_OTLP_ENDPOINT", v, true)
	}
	return "", errors.New("profiler: no endpoint, set Config.Endpoint, Config.EndpointURL or OTEL_EXPORTER_OTLP_ENDPOINT")
}

func endpointURL(source, raw string, base bool) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("profiler: %s %q is not an http or https URL", source, raw)
	}
	u.RawPath = ""
	if base {
		u.Path = path.Join("/", u.Path, profilesPath)
	} else if u.Path == "" {
		u.Path = "/"
	}
	return u.String(), nil
}

// parseList reads the key1=value1,key2=value2 format the OTel environment
// variables use, with percent-encoded values.
func parseList(s string) map[string]string {
	out := map[string]string{}
	for _, pair := range strings.Split(s, ",") {
		k, v, ok := strings.Cut(pair, "=")
		k = strings.TrimSpace(k)
		if !ok || k == "" {
			continue
		}
		if decoded, err := url.PathUnescape(strings.TrimSpace(v)); err == nil {
			v = decoded
		}
		out[k] = strings.TrimSpace(v)
	}
	return out
}

// newInstanceID returns a random version 4 UUID, as semantic conventions
// suggest for service.instance.id when nothing better identifies the process.
func newInstanceID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

func executableName() string {
	exe, err := os.Executable()
	if err != nil {
		return "go"
	}
	return filepath.Base(exe)
}
