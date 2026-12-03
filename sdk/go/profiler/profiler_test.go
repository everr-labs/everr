package profiler

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"runtime/pprof"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	pb "go.opentelemetry.io/proto/otlp/profiles/v1development"
	"google.golang.org/protobuf/proto"
)

var sink [][]byte

// TestMain clears the OTel variables of the shell running the tests, so each
// test sees only the ones it sets.
func TestMain(m *testing.M) {
	for _, kv := range os.Environ() {
		if name, _, _ := strings.Cut(kv, "="); strings.HasPrefix(name, "OTEL_") {
			os.Unsetenv(name)
		}
	}
	os.Exit(m.Run())
}

func TestProfilerExportsCPUAndHeapLinkedToSpans(t *testing.T) {
	requests := make(chan *http.Request, 4)
	bodies := make(chan *pb.ProfilesData, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		zr, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Errorf("body is not gzip: %v", err)
			return
		}
		raw, _ := io.ReadAll(zr)
		var req pb.ProfilesData
		if err := proto.Unmarshal(raw, &req); err != nil {
			t.Errorf("body is not an OTLP profiles request: %v", err)
		}
		requests <- r
		bodies <- &req
	}))
	defer server.Close()

	p, err := Start(Config{
		Endpoint:    strings.TrimPrefix(server.URL, "http://"),
		Insecure:    true,
		Compression: "gzip",
		Headers:     map[string]string{"Authorization": "Bearer test-key"},
		ServiceName: "checkout",
		Interval:    time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}

	tracer := TracerProvider(sdktrace.NewTracerProvider()).Tracer("test")
	ctx, span := tracer.Start(context.Background(), "burn")
	pprof.Do(ctx, pprof.Labels("endpoint", "/checkout"), func(context.Context) {
		deadline := time.Now().Add(500 * time.Millisecond)
		for time.Now().Before(deadline) {
			sink = append(sink, make([]byte, 64<<10))
			if len(sink) > 256 {
				sink = sink[:0]
			}
		}
	})
	span.End()
	runtime.GC()

	if err := p.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}

	var r *http.Request
	select {
	case r = <-requests:
	case <-time.After(10 * time.Second):
		t.Fatal("no export reached the endpoint")
	}
	req := <-bodies
	if r.URL.Path != "/v1development/profiles" || r.Header.Get("Authorization") != "Bearer test-key" {
		t.Fatalf("request = %s %v", r.URL.Path, r.Header)
	}

	d := req.Dictionary
	text := func(i int32) string { return d.StringTable[i] }
	resource := map[string]string{}
	for _, kv := range req.ResourceProfiles[0].Resource.Attributes {
		resource[kv.Key] = kv.Value.GetStringValue()
	}
	if resource["service.name"] != "checkout" {
		t.Fatalf("resource = %v", resource)
	}

	types := map[string]string{}
	linked := false
	labeled := false
	traceID, spanID := span.SpanContext().TraceID(), span.SpanContext().SpanID()
	for _, prof := range req.ResourceProfiles[0].ScopeProfiles[0].Profiles {
		types[text(prof.SampleType.TypeStrindex)] = text(prof.SampleType.UnitStrindex)
		if text(prof.SampleType.TypeStrindex) != "cpu" {
			continue
		}
		for _, s := range prof.Samples {
			link := d.LinkTable[s.LinkIndex]
			if bytes.Equal(link.TraceId, traceID[:]) && bytes.Equal(link.SpanId, spanID[:]) {
				linked = true
			}
			if sampleAttrs(d, s)["endpoint"] == "/checkout" {
				labeled = true
			}
		}
	}
	want := map[string]string{
		"cpu": "nanoseconds", "samples": "count",
		"inuse_space": "bytes", "inuse_objects": "count",
		"alloc_space": "bytes", "alloc_objects": "count",
	}
	for typ, unit := range want {
		if types[typ] != unit {
			t.Errorf("sample type %s = %q, want %q (got %v)", typ, types[typ], unit, types)
		}
	}
	if !linked {
		t.Error("no CPU sample links to the span that was active")
	}
	if !labeled {
		t.Error("no CPU sample carries the pprof.Do label")
	}
}

func TestUnsampledSpanAddsNoLabels(t *testing.T) {
	tp := sdktrace.NewTracerProvider(sdktrace.WithSampler(sdktrace.NeverSample()))
	ctx, span := TracerProvider(tp).Tracer("test").Start(context.Background(), "skipped")
	defer span.End()

	if _, ok := pprof.Label(ctx, spanIDLabel); ok {
		t.Fatal("unsampled span must not label the goroutine")
	}
}

func TestTracerFromSpanLabelsItsSpans(t *testing.T) {
	_, parent := TracerProvider(sdktrace.NewTracerProvider()).Tracer("test").Start(context.Background(), "parent")
	defer parent.End()

	ctx, child := parent.TracerProvider().Tracer("test").Start(context.Background(), "child")
	defer child.End()

	if got, _ := pprof.Label(ctx, spanIDLabel); got != child.SpanContext().SpanID().String() {
		t.Fatalf("span_id label = %q, want the child span", got)
	}
}

func TestStopCancelsAHungExport(t *testing.T) {
	hung := make(chan struct{}, 1)
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case hung <- struct{}{}:
		default:
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	defer close(release)

	p, err := Start(Config{EndpointURL: server.URL, Interval: 50 * time.Millisecond, HTTPClient: &http.Client{}})
	if err != nil {
		t.Fatal(err)
	}
	// An interval's export is in flight, with the next CPU profile running.
	<-hung
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	started := time.Now()
	if err := p.Stop(ctx); err != context.DeadlineExceeded {
		t.Fatalf("Stop = %v, want the context's deadline", err)
	}
	if waited := time.Since(started); waited > 5*time.Second {
		t.Fatalf("Stop took %s", waited)
	}
	select {
	case <-p.done:
	case <-time.After(5 * time.Second):
		t.Fatal("profiling loop still running after its export was cancelled")
	}
	if err := pprof.StartCPUProfile(io.Discard); err != nil {
		t.Fatalf("CPU profile still held after Stop: %v", err)
	}
	pprof.StopCPUProfile()
}

type stuckTransport struct{ release chan struct{} }

func (t stuckTransport) RoundTrip(*http.Request) (*http.Response, error) {
	<-t.release
	return nil, io.EOF
}

func TestStopReturnsOnItsDeadlineWhenAnExportIgnoresCancellation(t *testing.T) {
	transport := stuckTransport{release: make(chan struct{})}
	defer close(transport.release)
	p, err := Start(Config{EndpointURL: "http://collector.invalid", Interval: time.Hour, HTTPClient: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	started := time.Now()
	if err := p.Stop(ctx); err != context.DeadlineExceeded {
		t.Fatalf("Stop = %v, want the context's deadline", err)
	}
	if waited := time.Since(started); waited > 2*time.Second {
		t.Fatalf("Stop took %s", waited)
	}
}

func TestDisabledSDKSendsNothing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("a disabled profiler must not export")
	}))
	defer server.Close()
	t.Setenv("OTEL_SDK_DISABLED", "true")
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", server.URL)

	p, err := Start(Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestEndpointResolution(t *testing.T) {
	tests := []struct {
		name                      string
		cfg                       Config
		env, envBase, envInsecure string
		want                      string
	}{
		{name: "nothing set", want: "http://localhost:4318/v1development/profiles"},
		{name: "host and port", cfg: Config{Endpoint: "ingest.example.com:443"}, want: "https://ingest.example.com:443/v1development/profiles"},
		{name: "insecure host and port", cfg: Config{Endpoint: "localhost:4318", Insecure: true}, want: "http://localhost:4318/v1development/profiles"},
		{name: "IPv6 host and port", cfg: Config{Endpoint: "[::1]:4318", Insecure: true}, want: "http://[::1]:4318/v1development/profiles"},
		{name: "host keeps the scheme and base path from env", cfg: Config{Endpoint: "other:4318"}, envBase: "http://collector:4318/otlp", want: "http://other:4318/otlp/v1development/profiles"},
		{name: "URL used as is", cfg: Config{EndpointURL: "https://ingest.example.com/custom"}, want: "https://ingest.example.com/custom"},
		{name: "URL without a path", cfg: Config{EndpointURL: "https://ingest.example.com"}, want: "https://ingest.example.com/"},
		{name: "URL wins over env", cfg: Config{EndpointURL: "https://a.example.com/p"}, envBase: "http://b.example.com", want: "https://a.example.com/p"},
		{name: "signal env used as is", env: "http://collector:4318/p", envBase: "https://b.example.com", want: "http://collector:4318/p"},
		{name: "base env gets the signal path", envBase: "https://ingest.example.com/otlp/", want: "https://ingest.example.com/otlp/v1development/profiles"},
		{name: "insecure env", envBase: "https://collector:4318", envInsecure: "true", want: "http://collector:4318/v1development/profiles"},
		{name: "blank insecure env is unset", envBase: "http://collector:4318", envInsecure: " ", want: "http://collector:4318/v1development/profiles"},
		{name: "invalid base env unused next to the signal env", env: "https://collector:4318/p", envBase: "collector:4317", want: "https://collector:4318/p"},
		{name: "invalid env unused next to EndpointURL", cfg: Config{EndpointURL: "https://a.example.com/p"}, envBase: "collector:4317", want: "https://a.example.com/p"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT", tt.env)
			t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", tt.envBase)
			t.Setenv("OTEL_EXPORTER_OTLP_INSECURE", tt.envInsecure)
			t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_INSECURE", "")
			got, err := resolveEndpoint(tt.cfg, false)
			if err != nil || got != tt.want {
				t.Fatalf("resolveEndpoint = %q, %v; want %q", got, err, tt.want)
			}
		})
	}
}

func TestHeadersReplaceLowerPrecedenceSources(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_HEADERS", "a=1,b=2")
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS", "")
	r, _ := resolve(Config{})
	if len(r.headers) != 2 || r.headers["a"] != "1" {
		t.Errorf("headers = %v, want the generic env headers", r.headers)
	}

	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS", "c=3")
	r, _ = resolve(Config{})
	if len(r.headers) != 1 || r.headers["c"] != "3" {
		t.Errorf("headers = %v, want only the profiles env headers", r.headers)
	}

	r, _ = resolve(Config{Headers: map[string]string{"d": "4"}})
	if len(r.headers) != 1 || r.headers["d"] != "4" {
		t.Errorf("headers = %v, want only the configured headers", r.headers)
	}

	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS", " ")
	r, _ = resolve(Config{})
	if r.headers["a"] != "1" {
		t.Errorf("headers = %v, want a blank profiles variable to leave the generic headers", r.headers)
	}
}

func TestInvalidHeaderEntriesFailAtStart(t *testing.T) {
	for _, v := range []string{"Authorization=Bearer%20k,bad key=x", "novalue", "a=%zz"} {
		t.Setenv("OTEL_EXPORTER_OTLP_HEADERS", v)
		if _, err := resolve(Config{}); err == nil {
			t.Errorf("OTEL_EXPORTER_OTLP_HEADERS=%q must fail", v)
		}
	}

	t.Setenv("OTEL_EXPORTER_OTLP_HEADERS", "Authorization=Bearer%20k, ,")
	if r, err := resolve(Config{}); err != nil || r.headers["Authorization"] != "Bearer k" {
		t.Errorf("headers = %v, %v; want blank entries skipped", r.headers, err)
	}

	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS", "a=1")
	if _, err := resolve(Config{}); err != nil {
		t.Errorf("unused generic headers must not fail: %v", err)
	}
}

func TestServiceNamePrecedence(t *testing.T) {
	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "service.name=from-attributes")
	t.Setenv("OTEL_SERVICE_NAME", " from-env ")
	if r, _ := resolve(Config{}); r.resource["service.name"] != "from-env" {
		t.Errorf("service.name = %q, want OTEL_SERVICE_NAME over OTEL_RESOURCE_ATTRIBUTES", r.resource["service.name"])
	}
	if r, _ := resolve(Config{ResourceAttributes: map[string]string{"service.name": "from-config"}}); r.resource["service.name"] != "from-config" {
		t.Errorf("service.name = %q, want Config over the environment", r.resource["service.name"])
	}
}

type wrappedTransport struct{ http.RoundTripper }

func TestStartWithAReplacedDefaultTransport(t *testing.T) {
	original := http.DefaultTransport
	http.DefaultTransport = wrappedTransport{original}
	defer func() { http.DefaultTransport = original }()

	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()

	p, err := Start(Config{EndpointURL: closed.URL, Interval: time.Hour, DisableCPU: true})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = p.Stop(ctx)
}

func TestInvalidEndpointsFailAtStart(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "")
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT", "")
	for _, cfg := range []Config{
		{Endpoint: "https://ingest.example.com"},
		{Endpoint: "https:ingest.example.com"},
		{Endpoint: "ingest.example.com:notaport"},
		{Endpoint: "ingest.example.com:443 "},
		{Endpoint: "ingest example.com"},
		{Endpoint: "::1:4318"},
		{Endpoint: "ingest.example.com:443?x=1"},
		{EndpointURL: "ingest.example.com:4318"},
		{Endpoint: "a.example.com:443", EndpointURL: "https://b.example.com"},
	} {
		if _, err := resolve(cfg); err == nil {
			t.Errorf("resolve(%+v) must fail", cfg)
		}
	}
}

func TestDisableCPUSendsHeapOnlyAndLeavesTheCPUProfileFree(t *testing.T) {
	bodies := make(chan *pb.ProfilesData, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Content-Encoding") != "" {
			t.Errorf("Content-Encoding = %q, want none by default", r.Header.Get("Content-Encoding"))
		}
		if r.Header.Get("Content-Type") != "application/x-protobuf" {
			t.Errorf("Content-Type = %q, want Headers unable to replace it", r.Header.Get("Content-Type"))
		}
		if !strings.HasPrefix(r.Header.Get("User-Agent"), "Everr Go Profiler/") {
			t.Errorf("User-Agent = %q", r.Header.Get("User-Agent"))
		}
		raw, _ := io.ReadAll(r.Body)
		var req pb.ProfilesData
		_ = proto.Unmarshal(raw, &req)
		bodies <- &req
	}))
	defer server.Close()

	p, err := Start(Config{
		EndpointURL: server.URL,
		DisableCPU:  true,
		Interval:    time.Hour,
		Headers:     map[string]string{"Content-Type": "text/plain"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := pprof.StartCPUProfile(io.Discard); err != nil {
		t.Fatalf("CPU profile held with DisableCPU: %v", err)
	}
	pprof.StopCPUProfile()
	if err := p.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}

	var req *pb.ProfilesData
	select {
	case req = <-bodies:
	case <-time.After(10 * time.Second):
		t.Fatal("no export reached the endpoint")
	}
	types := map[string]bool{}
	for _, prof := range req.ResourceProfiles[0].ScopeProfiles[0].Profiles {
		types[req.Dictionary.StringTable[prof.SampleType.TypeStrindex]] = true
	}
	if types["cpu"] || types["samples"] || !types["inuse_space"] {
		t.Errorf("sample types = %v, want heap only", types)
	}
}

type panickyTransport struct{ calls atomic.Int32 }

func (t *panickyTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if t.calls.Add(1) == 1 {
		panic("boom")
	}
	return http.DefaultTransport.RoundTrip(r)
}

func TestPanicInAnIntervalKeepsProfiling(t *testing.T) {
	received := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case received <- struct{}{}:
		default:
		}
	}))
	defer server.Close()

	p, err := Start(Config{
		EndpointURL: server.URL,
		Interval:    50 * time.Millisecond,
		HTTPClient:  &http.Client{Transport: &panickyTransport{}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Stop(context.Background())

	select {
	case <-received:
	case <-time.After(10 * time.Second):
		t.Fatal("no export after the panicking interval")
	}
}

func TestServiceInstanceID(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://ingest.example.com")
	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "")

	a, _ := resolve(Config{})
	b, _ := resolve(Config{Interval: time.Minute})
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(a.resource["service.instance.id"]) {
		t.Errorf("service.instance.id = %q, want a version 4 UUID", a.resource["service.instance.id"])
	}
	if a.resource["service.instance.id"] != b.resource["service.instance.id"] {
		t.Errorf("service.instance.id = %q and %q, want one ID for the process", a.resource["service.instance.id"], b.resource["service.instance.id"])
	}

	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "service.instance.id=pod-0")
	env, _ := resolve(Config{})
	if got := env.resource["service.instance.id"]; got != "pod-0" {
		t.Errorf("service.instance.id = %q, want pod-0 from OTEL_RESOURCE_ATTRIBUTES", got)
	}

	set, _ := resolve(Config{ResourceAttributes: map[string]string{"service.instance.id": "pod-1"}})
	if got := set.resource["service.instance.id"]; got != "pod-1" {
		t.Errorf("service.instance.id = %q, want the configured pod-1", got)
	}
}

func TestResolveFromEnvironment(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://ingest.example.com/")
	t.Setenv("OTEL_EXPORTER_OTLP_HEADERS", "Authorization=Bearer%20secret")
	t.Setenv("OTEL_SERVICE_NAME", "api")
	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment.name=prod")

	r, err := resolve(Config{})
	if err != nil {
		t.Fatal(err)
	}
	if r.endpoint != "https://ingest.example.com/v1development/profiles" {
		t.Errorf("endpoint = %s", r.endpoint)
	}
	if r.headers["Authorization"] != "Bearer secret" {
		t.Errorf("headers = %v", r.headers)
	}
	if r.resource["service.name"] != "api" || r.resource["deployment.environment.name"] != "prod" {
		t.Errorf("resource = %v", r.resource)
	}
}

func TestExportTimeoutFromEnvironment(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_TIMEOUT", "2000")
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_TIMEOUT", "")
	r, err := resolve(Config{EndpointURL: "https://ingest.example.com"})
	if err != nil || r.timeout != 2*time.Second {
		t.Fatalf("timeout = %s, %v; want 2s", r.timeout, err)
	}

	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_TIMEOUT", "500")
	if r, _ = resolve(Config{EndpointURL: "https://ingest.example.com"}); r.timeout != 500*time.Millisecond {
		t.Errorf("timeout = %s, want the profiles variable's 500ms", r.timeout)
	}
	if r, _ = resolve(Config{EndpointURL: "https://ingest.example.com", Timeout: time.Minute}); r.timeout != time.Minute {
		t.Errorf("timeout = %s, want the configured 1m", r.timeout)
	}
}

func TestCompressionFromEnvironment(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_COMPRESSION", "gzip")
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_COMPRESSION", "")
	if r, _ := resolve(Config{EndpointURL: "https://ingest.example.com"}); !r.gzip {
		t.Error("OTEL_EXPORTER_OTLP_COMPRESSION=gzip must compress")
	}
	if r, _ := resolve(Config{EndpointURL: "https://ingest.example.com", Compression: "none"}); r.gzip {
		t.Error("Compression none must win over the environment")
	}
	if _, err := resolve(Config{EndpointURL: "https://ingest.example.com", Compression: "zstd"}); err == nil {
		t.Error("an unknown compression must fail")
	}
}

func TestCertificateFromEnvironment(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer server.Close()
	ca := filepath.Join(t.TempDir(), "ca.pem")
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	if err := os.WriteFile(ca, cert, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_CERTIFICATE", "")

	t.Setenv("OTEL_EXPORTER_OTLP_CERTIFICATE", "")
	p := &Profiler{ctx: context.Background()}
	if p.cfg, _ = resolve(Config{EndpointURL: server.URL}); p.export(&pb.ProfilesData{}) == nil {
		t.Fatal("export to a server with an unknown CA must fail without its certificate")
	}

	t.Setenv("OTEL_EXPORTER_OTLP_CERTIFICATE", ca)
	if p.cfg, _ = resolve(Config{EndpointURL: server.URL}); p.export(&pb.ProfilesData{}) != nil {
		t.Fatalf("export with OTEL_EXPORTER_OTLP_CERTIFICATE: %v", p.export(&pb.ProfilesData{}))
	}

	if _, err := resolve(Config{EndpointURL: "http://collector:4318"}); err == nil {
		t.Error("a certificate with an HTTP endpoint must fail")
	}
}

func TestClientCertificateFromEnvironment(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	certFile, keyFile := filepath.Join(dir, "client.pem"), filepath.Join(dir, "client.key")
	_ = os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	_ = os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600)

	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_CLIENT_CERTIFICATE", certFile)
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_CLIENT_KEY", keyFile)
	// The generic pair is replaced by the profiles one, so its missing files
	// are never read.
	t.Setenv("OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE", filepath.Join(dir, "missing.pem"))
	t.Setenv("OTEL_EXPORTER_OTLP_CLIENT_KEY", filepath.Join(dir, "missing.key"))

	tlsCfg, err := resolveTLS(Config{})
	if err != nil {
		t.Fatal(err)
	}
	if tlsCfg == nil || len(tlsCfg.Certificates) != 1 {
		t.Fatalf("TLS config = %+v, want the profiles client certificate", tlsCfg)
	}
}

func TestTimeoutBoundsExportsWithACustomClient(t *testing.T) {
	requests := make(chan struct{}, 1)
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case requests <- struct{}{}:
		default:
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	defer close(release)

	p, err := Start(Config{
		EndpointURL: server.URL,
		Interval:    50 * time.Millisecond,
		Timeout:     100 * time.Millisecond,
		DisableCPU:  true,
		HTTPClient:  &http.Client{},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = p.Stop(ctx)
	}()

	// The second export proves the first one was cut off by the timeout.
	for range 2 {
		select {
		case <-requests:
		case <-time.After(5 * time.Second):
			t.Fatal("a hung export blocked the next interval")
		}
	}
}

func TestDefaultTimeout(t *testing.T) {
	r, err := resolve(Config{})
	if err != nil || r.timeout != 10*time.Second || r.client.Timeout != 10*time.Second {
		t.Fatalf("timeout = %s (client %s), %v; want 10s", r.timeout, r.client.Timeout, err)
	}
	if _, err := resolve(Config{Timeout: -time.Second}); err == nil {
		t.Error("a negative Timeout must fail")
	}
}

func TestTLSClientConfig(t *testing.T) {
	cfg := &tls.Config{ServerName: "collector"}
	r, err := resolve(Config{TLSClientConfig: cfg})
	if err != nil {
		t.Fatal(err)
	}
	if r.endpoint != "https://localhost:4318/v1development/profiles" {
		t.Errorf("endpoint = %s, want HTTPS when TLS is configured and no endpoint is", r.endpoint)
	}
	if r.transport.TLSClientConfig == cfg || r.transport.TLSClientConfig.ServerName != "collector" {
		t.Error("the transport must use a copy of TLSClientConfig")
	}
}

func TestStopClosesIdleConnections(t *testing.T) {
	closed := make(chan struct{}, 1)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	server.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateClosed {
			select {
			case closed <- struct{}{}:
			default:
			}
		}
	}
	server.Start()
	defer server.Close()

	p, err := Start(Config{EndpointURL: server.URL, Interval: time.Hour, DisableCPU: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("the export connection stayed open after Stop")
	}
}
