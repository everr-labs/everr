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
	"net"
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
	defaultTimeout  = 10 * time.Second
	// maxResponseSize caps how much of a response is read, as the OTel
	// exporters' default does.
	maxResponseSize = 4 << 20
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
// these fields override it. Each OTEL_EXPORTER_OTLP_PROFILES_* variable
// replaces its generic OTEL_EXPORTER_OTLP_* one, and a blank variable counts
// as unset. With no endpoint set, profiles go to the spec's default,
// http://localhost:4318/v1development/profiles, or to
// https://localhost:4318/v1development/profiles when TLS is configured.
//
// Unlike the exporters, which log a value they cannot use and fall back to a
// default, Start fails on an invalid value in use, and when both Endpoint and
// EndpointURL are set.
//
// Exports are not retried: an interval that fails to export is dropped, and
// the next interval carries on. Partial success responses are not read, and
// OTEL_EXPORTER_OTLP_PROTOCOL is ignored, since profiles always go as
// OTLP/HTTP protobuf.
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
	// OTEL_EXPORTER_OTLP_PROFILES_HEADERS. They can replace User-Agent but not
	// Content-Type or Content-Encoding.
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
	// Timeout bounds each export, like the OTel Go exporters' WithTimeout. It
	// cannot be negative.
	// Defaults to OTEL_EXPORTER_OTLP_PROFILES_TIMEOUT or
	// OTEL_EXPORTER_OTLP_TIMEOUT (a positive number of milliseconds; the
	// exporters also take 0 for no timeout), then 10s.
	Timeout time.Duration
	// Compression is "gzip" or "none", like the OTel Go exporters'
	// WithCompression. Defaults to OTEL_EXPORTER_OTLP_PROFILES_COMPRESSION or
	// OTEL_EXPORTER_OTLP_COMPRESSION, then "none". The values are lowercase.
	Compression string
	// TLSClientConfig configures TLS, like the OTel Go exporters'
	// WithTLSClientConfig. Defaults to the CA from
	// OTEL_EXPORTER_OTLP_CERTIFICATE and the client certificate from
	// OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE and OTEL_EXPORTER_OTLP_CLIENT_KEY,
	// or their _PROFILES_ variants. It cannot be combined with an HTTP
	// endpoint.
	TLSClientConfig *tls.Config
	// HTTPClient sends the exports, like the OTel Go exporters'
	// WithHTTPClient. When set, it uses its own TLS settings and timeout.
	// Unlike WithHTTPClient, Timeout (or OTEL_EXPORTER_OTLP_TIMEOUT, or 10s)
	// still bounds each export, since nothing else would stop a hung export
	// from blocking profiling and Stop. TLS settings are still read and still
	// fail with an HTTP endpoint, as in the exporters.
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
	// timeout bounds each export, with a custom HTTPClient too.
	timeout time.Duration
	// transport is the profiler's own, nil with a custom HTTPClient.
	transport *http.Transport
	gzip      bool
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
	if p.cfg.gzip {
		var gz bytes.Buffer
		zw := gzip.NewWriter(&gz)
		_, _ = zw.Write(body)
		if err := zw.Close(); err != nil {
			return err
		}
		body = gz.Bytes()
	}

	// The deadline applies with a custom HTTPClient too: nothing above the
	// profiler bounds an export, as the trace SDK's batch processor does for
	// the exporters.
	ctx, cancel := context.WithTimeout(p.ctx, p.cfg.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.cfg.endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	// Headers can replace the User-Agent, as in the OTel exporters, but not
	// the Content-Type or Content-Encoding the body depends on. The exporters
	// let a Content-Encoding from Headers through when they do not compress.
	req.Header.Set("User-Agent", "Everr Go Profiler/"+version)
	for k, v := range p.cfg.headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/x-protobuf")
	if p.cfg.gzip {
		req.Header.Set("Content-Encoding", "gzip")
	} else {
		req.Header.Del("Content-Encoding")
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
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxResponseSize))
	return nil
}

func resolve(cfg Config) (resolved, error) {
	tlsCfg, err := resolveTLS(cfg)
	if err != nil {
		return resolved{}, err
	}
	endpoint, err := resolveEndpoint(cfg, tlsCfg != nil)
	if err != nil {
		return resolved{}, err
	}

	// Each source replaces the previous one, as in the OTel Go exporters, so
	// only the one in use is parsed.
	headers := cfg.Headers
	if headers == nil {
		name, v := envValue("HEADERS")
		if headers, err = parseHeaders(name, v); err != nil {
			return resolved{}, err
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
	compressed, err := resolveCompression(cfg)
	if err != nil {
		return resolved{}, err
	}
	// TLS settings are checked against the scheme even with a custom
	// HTTPClient, as the OTel exporters do.
	if tlsCfg != nil && strings.HasPrefix(endpoint, "http://") {
		return resolved{}, fmt.Errorf("profiler: TLS is configured but the endpoint %s is HTTP", endpoint)
	}
	timeout, err := resolveTimeout(cfg)
	if err != nil {
		return resolved{}, err
	}
	r := resolved{endpoint: endpoint, headers: headers, resource: resource, interval: interval, client: cfg.HTTPClient, timeout: timeout, gzip: compressed, cpu: !cfg.DisableCPU}
	if r.client == nil {
		r.transport = newTransport()
		r.transport.TLSClientConfig = tlsCfg
		r.client = &http.Client{Timeout: timeout, Transport: r.transport}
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
	if cfg.Timeout < 0 {
		return 0, fmt.Errorf("profiler: Config.Timeout %s is negative", cfg.Timeout)
	}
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
// each profiles variable replaces its generic one, and a TLSClientConfig in
// Config replaces both. Only the files in use are read.
func resolveTLS(cfg Config) (*tls.Config, error) {
	if cfg.TLSClientConfig != nil {
		return cfg.TLSClientConfig.Clone(), nil
	}
	var tlsCfg *tls.Config
	if name, file := envValue("CERTIFICATE"); file != "" {
		pem, err := os.ReadFile(file)
		if err != nil {
			return nil, fmt.Errorf("profiler: %s: %w", name, err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("profiler: %s %s holds no PEM certificate", name, file)
		}
		tlsCfg = &tls.Config{RootCAs: pool}
	}
	for _, prefix := range []string{"OTEL_EXPORTER_OTLP_PROFILES_", "OTEL_EXPORTER_OTLP_"} {
		certFile := strings.TrimSpace(os.Getenv(prefix + "CLIENT_CERTIFICATE"))
		keyFile := strings.TrimSpace(os.Getenv(prefix + "CLIENT_KEY"))
		if certFile == "" || keyFile == "" {
			continue
		}
		cert, err := tls.LoadX509KeyPair(certFile, keyFile)
		if err != nil {
			return nil, fmt.Errorf("profiler: %sCLIENT_CERTIFICATE and %sCLIENT_KEY: %w", prefix, prefix, err)
		}
		if tlsCfg == nil {
			tlsCfg = &tls.Config{}
		}
		tlsCfg.Certificates = []tls.Certificate{cert}
		break
	}
	return tlsCfg, nil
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

// resolveEndpoint follows the OTel Go OTLP/HTTP exporters: the environment
// sets the scheme, host and path, then the Config fields override parts of
// them.
func resolveEndpoint(cfg Config, tlsConfigured bool) (string, error) {
	if cfg.Endpoint != "" && cfg.EndpointURL != "" {
		return "", errors.New("profiler: set Config.Endpoint or Config.EndpointURL, not both")
	}
	t := target{host: "localhost:4318", path: profilesPath}
	defaulted := true
	// A full URL in Config replaces everything the environment sets, and the
	// profiles variable replaces the generic one, so only the endpoint in use
	// is parsed.
	if cfg.EndpointURL == "" {
		name, v := envValue("ENDPOINT")
		if v != "" {
			if err := t.setURL(name, v, name == "OTEL_EXPORTER_OTLP_ENDPOINT"); err != nil {
				return "", err
			}
			defaulted = false
		}
	}
	if _, v := envValue("INSECURE"); v != "" {
		t.insecure = strings.EqualFold(v, "true")
		defaulted = false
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
	// With nothing configured, use the spec's default, http://localhost:4318.
	// A host from Endpoint alone, or TLS settings, keep the Go exporters'
	// HTTPS default.
	if defaulted && cfg.Endpoint == "" && cfg.EndpointURL == "" && !tlsConfigured {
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
