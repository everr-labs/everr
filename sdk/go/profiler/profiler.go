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
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"runtime/pprof"
	"strconv"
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
	defaultTimeout  = 10 * time.Second
	profilesPath    = "/v1development/profiles"
)

// Config configures the profiler. Unset fields fall back to the standard
// OpenTelemetry environment variables.
//
// Endpoint, EndpointURL, Insecure and Headers behave like the OTel Go
// OTLP/HTTP exporters' WithEndpoint, WithEndpointURL, WithInsecure and
// WithHeaders. The environment is read first (OTEL_EXPORTER_OTLP_ENDPOINT as a
// base URL, OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT as is,
// OTEL_EXPORTER_OTLP_INSECURE, and the matching _HEADERS variables), then
// these fields override it. With nothing set, profiles go to
// https://localhost:4318/v1development/profiles.
type Config struct {
	// Endpoint is the host and port profiles are sent to, such as
	// "ingest.example.com:443", with no scheme or path. It replaces only the
	// host: the scheme and path still come from the environment, defaulting
	// to HTTPS and /v1development/profiles. Set Endpoint or EndpointURL, not
	// both.
	Endpoint string
	// EndpointURL is the full URL profiles are posted to, such as
	// "https://ingest.example.com/v1development/profiles". Its scheme decides
	// between HTTP and HTTPS, and its path is used as is.
	EndpointURL string
	// Insecure sends over HTTP instead of HTTPS.
	Insecure bool
	// Headers are sent with every export, for example
	// {"Authorization": "Bearer <ingest-key>"}. When set, they replace the
	// headers from OTEL_EXPORTER_OTLP_HEADERS and
	// OTEL_EXPORTER_OTLP_PROFILES_HEADERS.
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
	// Timeout bounds each export, like the OTel Go exporters' WithTimeout.
	// Defaults to OTEL_EXPORTER_OTLP_PROFILES_TIMEOUT or
	// OTEL_EXPORTER_OTLP_TIMEOUT (milliseconds), then 10s.
	Timeout time.Duration
	// Compression is "gzip" or "none", like the OTel Go exporters'
	// WithCompression. Defaults to OTEL_EXPORTER_OTLP_PROFILES_COMPRESSION or
	// OTEL_EXPORTER_OTLP_COMPRESSION, then "none".
	Compression string
	// TLSClientConfig configures TLS, like the OTel Go exporters'
	// WithTLSClientConfig. Defaults to the CA from
	// OTEL_EXPORTER_OTLP_CERTIFICATE and the client certificate from
	// OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE and OTEL_EXPORTER_OTLP_CLIENT_KEY,
	// or their _PROFILES_ variants. It cannot be combined with an HTTP
	// endpoint.
	TLSClientConfig *tls.Config
	// HTTPClient sends the exports, like the OTel Go exporters'
	// WithHTTPClient. When set, Timeout, TLSClientConfig and their environment
	// variables are ignored and the client's own settings apply.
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
	// timeout bounds each export, 0 when a custom HTTPClient owns it.
	timeout time.Duration
	gzip    bool
	cpu     bool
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
	if p.cfg.gzip {
		var gz bytes.Buffer
		zw := gzip.NewWriter(&gz)
		_, _ = zw.Write(body)
		if err := zw.Close(); err != nil {
			return err
		}
		body = gz.Bytes()
	}

	ctx := p.ctx
	if p.cfg.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, p.cfg.timeout)
		defer cancel()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.cfg.endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-protobuf")
	if p.cfg.gzip {
		req.Header.Set("Content-Encoding", "gzip")
	}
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

	// Each source replaces the previous one, as in the OTel Go exporters.
	headers := parseList(os.Getenv("OTEL_EXPORTER_OTLP_HEADERS"))
	if v := os.Getenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS"); v != "" {
		headers = parseList(v)
	}
	if cfg.Headers != nil {
		headers = maps.Clone(cfg.Headers)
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
		resource["service.instance.id"] = instanceID()
	}
	resource["process.runtime.name"] = "go"
	resource["process.runtime.version"] = runtime.Version()
	resource["telemetry.sdk.language"] = "go"

	interval := cfg.Interval
	if interval <= 0 {
		interval = defaultInterval
	}
	compressed, err := resolveCompression(cfg)
	if err != nil {
		return resolved{}, err
	}
	tlsCfg, err := resolveTLS(cfg)
	if err != nil {
		return resolved{}, err
	}
	if tlsCfg != nil && strings.HasPrefix(endpoint, "http://") {
		return resolved{}, fmt.Errorf("profiler: TLS is configured but the endpoint %s is HTTP", endpoint)
	}
	r := resolved{endpoint: endpoint, headers: headers, resource: resource, interval: interval, client: cfg.HTTPClient, gzip: compressed, cpu: !cfg.DisableCPU}
	if r.client == nil {
		if r.timeout, err = resolveTimeout(cfg); err != nil {
			return resolved{}, err
		}
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.TLSClientConfig = tlsCfg
		r.client = &http.Client{Timeout: r.timeout, Transport: transport}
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

func resolveTimeout(cfg Config) (time.Duration, error) {
	if cfg.Timeout > 0 {
		return cfg.Timeout, nil
	}
	name, v := envValue("TIMEOUT")
	if v == "" {
		return defaultTimeout, nil
	}
	ms, err := strconv.Atoi(v)
	if err != nil || ms <= 0 {
		return 0, fmt.Errorf("profiler: %s %q is not a positive number of milliseconds", name, v)
	}
	return time.Duration(ms) * time.Millisecond, nil
}

func resolveCompression(cfg Config) (bool, error) {
	name, v := "Config.Compression", cfg.Compression
	if v == "" {
		name, v = envValue("COMPRESSION")
	}
	switch v {
	case "", "none":
		return false, nil
	case "gzip":
		return true, nil
	}
	return false, fmt.Errorf("profiler: %s %q must be gzip or none", name, v)
}

// resolveTLS reads the certificate variables as the OTel Go exporters do:
// the profiles variables replace the generic ones, and a TLSClientConfig in
// Config replaces both.
func resolveTLS(cfg Config) (*tls.Config, error) {
	if cfg.TLSClientConfig != nil {
		return cfg.TLSClientConfig, nil
	}
	var tlsCfg *tls.Config
	for _, prefix := range []string{"OTEL_EXPORTER_OTLP_", "OTEL_EXPORTER_OTLP_PROFILES_"} {
		if file := strings.TrimSpace(os.Getenv(prefix + "CERTIFICATE")); file != "" {
			pem, err := os.ReadFile(file)
			if err != nil {
				return nil, fmt.Errorf("profiler: %sCERTIFICATE: %w", prefix, err)
			}
			pool := x509.NewCertPool()
			if !pool.AppendCertsFromPEM(pem) {
				return nil, fmt.Errorf("profiler: %sCERTIFICATE %s holds no PEM certificate", prefix, file)
			}
			if tlsCfg == nil {
				tlsCfg = &tls.Config{}
			}
			tlsCfg.RootCAs = pool
		}
		certFile := strings.TrimSpace(os.Getenv(prefix + "CLIENT_CERTIFICATE"))
		keyFile := strings.TrimSpace(os.Getenv(prefix + "CLIENT_KEY"))
		if certFile != "" && keyFile != "" {
			cert, err := tls.LoadX509KeyPair(certFile, keyFile)
			if err != nil {
				return nil, fmt.Errorf("profiler: %sCLIENT_CERTIFICATE and %sCLIENT_KEY: %w", prefix, prefix, err)
			}
			if tlsCfg == nil {
				tlsCfg = &tls.Config{}
			}
			tlsCfg.Certificates = []tls.Certificate{cert}
		}
	}
	return tlsCfg, nil
}

// resolveEndpoint follows the OTel Go OTLP/HTTP exporters: the environment
// sets the scheme, host and path, then the Config fields override parts of
// them.
func resolveEndpoint(cfg Config) (string, error) {
	if cfg.Endpoint != "" && cfg.EndpointURL != "" {
		return "", errors.New("profiler: set Config.Endpoint or Config.EndpointURL, not both")
	}
	t := target{host: "localhost:4318", path: profilesPath}
	if v := os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"); v != "" {
		if err := t.setURL("OTEL_EXPORTER_OTLP_ENDPOINT", v, true); err != nil {
			return "", err
		}
	}
	if v := os.Getenv("OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT"); v != "" {
		if err := t.setURL("OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT", v, false); err != nil {
			return "", err
		}
	}
	for _, name := range []string{"OTEL_EXPORTER_OTLP_INSECURE", "OTEL_EXPORTER_OTLP_PROFILES_INSECURE"} {
		if v := os.Getenv(name); v != "" {
			t.insecure = strings.EqualFold(strings.TrimSpace(v), "true")
		}
	}

	if cfg.Endpoint != "" {
		u, err := url.Parse("http://" + cfg.Endpoint + "/")
		// A scheme, path or query in Endpoint leaves a different host, and
		// url.Parse rejects spaces and ports that are not numbers.
		if err != nil || u.Host != cfg.Endpoint || u.Hostname() == "" || u.Path != "/" {
			return "", fmt.Errorf("profiler: Config.Endpoint %q must be a host and port, such as ingest.example.com:443; set Config.EndpointURL for a URL", cfg.Endpoint)
		}
		t.host = cfg.Endpoint
	}
	if cfg.EndpointURL != "" {
		if err := t.setURL("Config.EndpointURL", cfg.EndpointURL, false); err != nil {
			return "", err
		}
	}
	if cfg.Insecure {
		t.insecure = true
	}

	scheme := "https"
	if t.insecure {
		scheme = "http"
	}
	return (&url.URL{Scheme: scheme, Host: t.host, Path: t.path}).String(), nil
}

type target struct {
	host     string
	path     string
	insecure bool
}

// setURL applies an endpoint URL. A base URL, as OTEL_EXPORTER_OTLP_ENDPOINT
// is, gets the profiles path appended. Any other URL is used as is, with an
// empty path meaning the root.
func (t *target) setURL(source, raw string, base bool) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("profiler: %s %q is not an http or https URL", source, raw)
	}
	t.host = u.Host
	t.insecure = u.Scheme == "http"
	switch {
	case base:
		t.path = path.Join("/", u.Path, profilesPath)
	case u.Path == "":
		t.path = "/"
	default:
		t.path = u.Path
	}
	return nil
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
