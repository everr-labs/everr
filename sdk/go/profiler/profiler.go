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
	"fmt"
	"io"
	"maps"
	"net"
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
	"unicode"

	"github.com/google/pprof/profile"
	"github.com/grafana/pyroscope-go/godeltaprof"
	"go.opentelemetry.io/otel"
	"google.golang.org/protobuf/proto"
)

const (
	scopeName = "github.com/everr-labs/everr/sdk/go/profiler"
	version   = "0.1.0"

	defaultInterval = 15 * time.Second
	// exportTimeout bounds each export, the OTel exporters' default.
	exportTimeout = 10 * time.Second
	// maxResponseSize caps how much of a response is read, as the OTel
	// exporters' default does.
	maxResponseSize = 4 << 20
	profilesPath    = "/v1development/profiles"
)

// Config configures the profiler. Unset fields fall back to the standard
// OpenTelemetry environment variables: OTEL_EXPORTER_OTLP_ENDPOINT (a base
// URL, /v1development/profiles is appended) or
// OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT (used as is), OTEL_EXPORTER_OTLP_HEADERS
// or OTEL_EXPORTER_OTLP_PROFILES_HEADERS, OTEL_SERVICE_NAME and
// OTEL_RESOURCE_ATTRIBUTES. Each profiles variable replaces its generic one,
// and a blank variable counts as unset. With no endpoint set, profiles go to
// http://localhost:4318/v1development/profiles.
//
// Exports are gzip-compressed OTLP/HTTP protobuf, bounded at 10s each, and
// not retried: an interval that fails to export is dropped, and the next one
// carries on. Start fails on an invalid value in use.
type Config struct {
	// EndpointURL is the full URL profiles are posted to, such as
	// "https://ingest.example.com/v1development/profiles", like the OTel Go
	// exporters' WithEndpointURL. Its path is used as is.
	EndpointURL string
	// Headers are sent with every export, for example
	// {"Authorization": "Bearer <ingest-key>"}. When set, they replace the
	// headers from the environment, like the OTel Go exporters' WithHeaders.
	Headers map[string]string
	// ServiceName sets service.name. Defaults to service.name from
	// ResourceAttributes, then OTEL_SERVICE_NAME, then OTEL_RESOURCE_ATTRIBUTES.
	ServiceName string
	// ResourceAttributes describe the process, such as
	// deployment.environment.name and service.version. Merged over
	// OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES.
	ResourceAttributes map[string]string
	// DisableCPU turns off CPU profiling and sends heap profiles only. Go
	// allows one CPU profile per process and the profiler holds it almost all
	// the time, so set this to leave it free for /debug/pprof/profile or
	// another CPU profiler.
	DisableCPU bool
	// Interval is how often profiles are collected and exported. Defaults to 15s.
	Interval time.Duration
	// HTTPClient sends the exports, for TLS settings, a proxy or a shorter
	// timeout. The 10s bound on each export still applies, since nothing else
	// would stop a hung export from blocking profiling and Stop.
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
	// transport is the profiler's own, nil with a custom HTTPClient.
	transport *http.Transport
	cpu       bool
}

// Start begins profiling. It fails when the configuration is invalid. When
// OTEL_SDK_DISABLED is true, it returns a profiler that does nothing.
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
	if p.cfg.transport != nil {
		// The connections of the profiler's own transport would otherwise
		// outlive Stop by up to its idle timeout.
		defer p.cfg.transport.CloseIdleConnections()
	}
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
// Collecting and parsing the profiles stays outside the recovery: a panic
// between stopping and restarting the CPU profile would leave it in an
// unknown state.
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

	// The deadline applies with a custom HTTPClient too: nothing above the
	// profiler bounds an export, as the trace SDK's batch processor does for
	// the exporters.
	ctx, cancel := context.WithTimeout(p.ctx, exportTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.cfg.endpoint, &gz)
	if err != nil {
		return err
	}
	// Headers can replace the User-Agent, as in the OTel exporters, but not
	// the Content-Type or Content-Encoding the body depends on.
	req.Header.Set("User-Agent", "Everr Go Profiler/"+version)
	for k, v := range p.cfg.headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/x-protobuf")
	req.Header.Set("Content-Encoding", "gzip")
	resp, err := p.cfg.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("%s: %s", resp.Status, strings.TrimSpace(string(msg)))
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxResponseSize))
	return nil
}

func resolve(cfg Config) (resolved, error) {
	endpoint, err := resolveEndpoint(cfg)
	if err != nil {
		return resolved{}, err
	}

	// Each source replaces the previous one, as in the OTel Go exporters, so
	// only the one in use is parsed.
	headers, source := cfg.Headers, "Config.Headers"
	if headers == nil {
		var v string
		source, v = envValue("HEADERS")
		if headers, err = parseHeaders(source, v); err != nil {
			return resolved{}, err
		}
	}
	// net/http rejects these on every request, so they fail here instead.
	for k, v := range headers {
		if !isHeaderToken(k) || !isHeaderValue(v) {
			return resolved{}, fmt.Errorf("profiler: %s has an invalid header %q", source, k)
		}
	}
	headers = maps.Clone(headers)

	// Later sources win: the environment, as the SDK's resource detector
	// reads it, then the Config fields, as code merged over it.
	resource := parseResource(os.Getenv("OTEL_RESOURCE_ATTRIBUTES"))
	if name := strings.TrimSpace(os.Getenv("OTEL_SERVICE_NAME")); name != "" {
		resource["service.name"] = name
	}
	maps.Copy(resource, cfg.ResourceAttributes)
	if cfg.ServiceName != "" {
		resource["service.name"] = cfg.ServiceName
	}
	if resource["service.name"] == "" {
		resource["service.name"] = "unknown_service:" + executableName()
	}
	if resource["service.instance.id"] == "" {
		resource["service.instance.id"] = instanceID()
	}
	resource["process.runtime.name"] = "go"
	resource["process.runtime.version"] = runtime.Version()
	resource["telemetry.sdk.language"] = "go"

	interval := cfg.Interval
	if interval <= 0 {
		interval = defaultInterval
	}
	r := resolved{endpoint: endpoint, headers: headers, resource: resource, interval: interval, client: cfg.HTTPClient, cpu: !cfg.DisableCPU}
	if r.client == nil {
		r.transport = newTransport()
		r.client = &http.Client{Timeout: exportTimeout, Transport: r.transport}
	}
	return r, nil
}

// envValue returns the profiles variable, or the generic one when it is
// unset, as the OTel exporters read their signal variables.
func envValue(name string) (string, string) {
	profiles := "OTEL_EXPORTER_OTLP_PROFILES_" + name
	if v := strings.TrimSpace(os.Getenv(profiles)); v != "" {
		return profiles, v
	}
	generic := "OTEL_EXPORTER_OTLP_" + name
	return generic, strings.TrimSpace(os.Getenv(generic))
}

// newTransport mirrors http.DefaultTransport's settings. The OTel exporters
// keep their own copy too, since a program may replace DefaultTransport with
// a RoundTripper that is not an *http.Transport.
func newTransport() *http.Transport {
	return &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   30 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
}

// resolveEndpoint picks the endpoint in use, as the OTel Go exporters do:
// EndpointURL, then OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT as is, then
// OTEL_EXPORTER_OTLP_ENDPOINT as a base URL for the profiles path.
func resolveEndpoint(cfg Config) (string, error) {
	if cfg.EndpointURL != "" {
		return endpointURL("Config.EndpointURL", cfg.EndpointURL, false)
	}
	name, v := envValue("ENDPOINT")
	if v == "" {
		return "http://localhost:4318" + profilesPath, nil
	}
	return endpointURL(name, v, name == "OTEL_EXPORTER_OTLP_ENDPOINT")
}

// endpointURL validates an http or https URL. A base URL gets the profiles
// path appended. Any other URL is used as is, with an empty path meaning the
// root.
func endpointURL(source, raw string, base bool) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("profiler: %s %q is not an http or https URL", source, raw)
	}
	urlPath := u.Path
	switch {
	case base:
		urlPath = path.Join("/", u.Path, profilesPath)
	case urlPath == "":
		urlPath = "/"
	}
	return (&url.URL{Scheme: u.Scheme, Host: u.Host, Path: urlPath}).String(), nil
}

// parseHeaders reads OTEL_EXPORTER_OTLP_HEADERS: key1=value1,key2=value2
// with percent-encoded values. An entry the OTel exporters would drop fails
// instead, since a dropped Authorization header fails every export.
func parseHeaders(name, s string) (map[string]string, error) {
	out := map[string]string{}
	if s == "" {
		return out, nil
	}
	for _, pair := range strings.Split(s, ",") {
		if strings.TrimSpace(pair) == "" {
			// A blank entry, as a trailing comma leaves, holds no header.
			continue
		}
		k, v, ok := strings.Cut(pair, "=")
		k = strings.TrimSpace(k)
		if !ok || !isHeaderToken(k) {
			return nil, fmt.Errorf("profiler: %s entry %q is not a header=value pair", name, strings.TrimSpace(pair))
		}
		decoded, err := url.PathUnescape(v)
		if err != nil {
			return nil, fmt.Errorf("profiler: %s value for %s: %w", name, k, err)
		}
		out[k] = strings.TrimSpace(decoded)
	}
	return out, nil
}

func isHeaderToken(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		switch {
		case c > unicode.MaxASCII:
			return false
		case unicode.IsLetter(c), unicode.IsDigit(c), strings.ContainsRune("!#$%&'*+-.^_`|~", c):
		default:
			return false
		}
	}
	return true
}

// isHeaderValue reports whether net/http will send v: no control
// characters other than tab.
func isHeaderValue(v string) bool {
	for i := 0; i < len(v); i++ {
		if c := v[i]; (c < ' ' && c != '\t') || c == 0x7f {
			return false
		}
	}
	return true
}

// parseResource reads OTEL_RESOURCE_ATTRIBUTES as the SDK's resource
// detector does: entries without "=" are skipped, and a value that fails to
// percent-decode is kept as written.
func parseResource(s string) map[string]string {
	out := map[string]string{}
	s = strings.TrimSpace(s)
	if s == "" {
		return out
	}
	for _, pair := range strings.Split(s, ",") {
		k, v, ok := strings.Cut(pair, "=")
		if !ok {
			continue
		}
		if decoded, err := url.PathUnescape(strings.TrimSpace(v)); err == nil {
			v = decoded
		}
		out[strings.TrimSpace(k)] = v
	}
	return out
}

// instanceID is a random version 4 UUID, generated once per process, as
// semantic conventions recommend for service.instance.id when nothing else
// identifies the instance.
var instanceID = sync.OnceValue(func() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
})

func executableName() string {
	exe, err := os.Executable()
	if err != nil {
		return "go"
	}
	return filepath.Base(exe)
}
