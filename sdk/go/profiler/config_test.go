package profiler

import (
	"compress/gzip"
	"context"
	"crypto/tls"
	"io"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	pb "go.opentelemetry.io/proto/otlp/profiles/v1development"
	"google.golang.org/protobuf/proto"
)

// recorder answers every export with 200 and keeps the last request, so a
// test sees what the profiler sends without a network.
type recorder struct {
	req      *http.Request
	deadline time.Duration
	body     *pb.ProfilesData
}

func (r *recorder) RoundTrip(req *http.Request) (*http.Response, error) {
	r.req = req
	if d, ok := req.Context().Deadline(); ok {
		r.deadline = time.Until(d)
	}
	var body io.Reader = req.Body
	if req.Header.Get("Content-Encoding") == "gzip" {
		zr, err := gzip.NewReader(req.Body)
		if err != nil {
			return nil, err
		}
		body = zr
	}
	raw, _ := io.ReadAll(body)
	r.body = &pb.ProfilesData{}
	if err := proto.Unmarshal(raw, r.body); err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
}

// exportOnce starts a heap-only profiler with cfg, stops it, and returns what
// its final export sent.
func exportOnce(t *testing.T, cfg Config) *recorder {
	t.Helper()
	rec := &recorder{}
	cfg.HTTPClient = &http.Client{Transport: rec}
	cfg.DisableCPU = true
	cfg.Interval = time.Hour
	p, err := Start(cfg)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if err := p.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if rec.req == nil {
		t.Fatal("no export was sent")
	}
	return rec
}

// startFails reports whether Start rejects cfg, stopping any profiler it
// started so a regression cannot hold the CPU profile for later tests.
func startFails(cfg Config) bool {
	cfg.DisableCPU = true
	p, err := Start(cfg)
	if err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = p.Stop(ctx)
	}
	return err != nil
}

func (r *recorder) resource() map[string]string {
	out := map[string]string{}
	for _, kv := range r.body.ResourceProfiles[0].Resource.Attributes {
		out[kv.Key] = kv.Value.GetStringValue()
	}
	return out
}

func TestEndpointResolution(t *testing.T) {
	tests := []struct {
		name                      string
		cfg                       Config
		env, envBase, envInsecure string
		want                      string
	}{
		{name: "nothing set", want: "http://localhost:4318/v1development/profiles"},
		{name: "nothing set with TLS", cfg: Config{TLSClientConfig: &tls.Config{}}, want: "https://localhost:4318/v1development/profiles"},
		{name: "host and port", cfg: Config{Endpoint: "ingest.example.com:443"}, want: "https://ingest.example.com:443/v1development/profiles"},
		{name: "insecure host and port", cfg: Config{Endpoint: "localhost:4318", Insecure: true}, want: "http://localhost:4318/v1development/profiles"},
		{name: "IPv6 host and port", cfg: Config{Endpoint: "[::1]:4318", Insecure: true}, want: "http://[::1]:4318/v1development/profiles"},
		{name: "scoped IPv6 host and port", cfg: Config{Endpoint: "[fe80::1%eth0]:4318", Insecure: true}, want: "http://[fe80::1%25eth0]:4318/v1development/profiles"},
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
			if got := exportOnce(t, tt.cfg).req.URL.String(); got != tt.want {
				t.Fatalf("posted to %s, want %s", got, tt.want)
			}
		})
	}
}

func TestInvalidConfigFailsAtStart(t *testing.T) {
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
		{EndpointURL: "http://collector:4318", TLSClientConfig: &tls.Config{}},
		{Timeout: -time.Second},
		{Compression: "zstd"},
		{Headers: map[string]string{"bad key": "x"}},
		{Headers: map[string]string{"Authorization": "Bearer\x00secret"}},
	} {
		if !startFails(cfg) {
			t.Errorf("Start(%+v) must fail", cfg)
		}
	}

	for _, v := range []string{"Authorization=Bearer%20k,bad key=x", "novalue", "a=%zz", "Authorization=Bearer%00secret"} {
		t.Setenv("OTEL_EXPORTER_OTLP_HEADERS", v)
		if !startFails(Config{}) {
			t.Errorf("Start with OTEL_EXPORTER_OTLP_HEADERS=%q must fail", v)
		}
	}
}

func TestHeaders(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_HEADERS", "Authorization=Bearer%20secret, ,")
	h := exportOnce(t, Config{}).req.Header
	if h.Get("Authorization") != "Bearer secret" {
		t.Errorf("Authorization = %q, want the decoded generic env header with blank entries skipped", h.Get("Authorization"))
	}
	if !strings.HasPrefix(h.Get("User-Agent"), "Everr Go Profiler/") {
		t.Errorf("User-Agent = %q", h.Get("User-Agent"))
	}

	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_HEADERS", "X-Profiles=1")
	h = exportOnce(t, Config{}).req.Header
	if h.Get("Authorization") != "" || h.Get("X-Profiles") != "1" {
		t.Errorf("headers = %v, want only the profiles env headers", h)
	}

	h = exportOnce(t, Config{Headers: map[string]string{
		"X-Config":     "1",
		"User-Agent":   "custom",
		"Content-Type": "text/plain",
	}}).req.Header
	if h.Get("X-Profiles") != "" || h.Get("X-Config") != "1" {
		t.Errorf("headers = %v, want only the configured headers", h)
	}
	if h.Get("User-Agent") != "custom" || h.Get("Content-Type") != "application/x-protobuf" {
		t.Errorf("headers = %v, want Headers to replace User-Agent but not Content-Type", h)
	}
}

func TestCompression(t *testing.T) {
	if got := exportOnce(t, Config{}).req.Header.Get("Content-Encoding"); got != "" {
		t.Errorf("Content-Encoding = %q, want none by default", got)
	}
	t.Setenv("OTEL_EXPORTER_OTLP_COMPRESSION", "gzip")
	if got := exportOnce(t, Config{}).req.Header.Get("Content-Encoding"); got != "gzip" {
		t.Errorf("Content-Encoding = %q, want gzip from the environment", got)
	}
	if got := exportOnce(t, Config{Compression: "none"}).req.Header.Get("Content-Encoding"); got != "" {
		t.Errorf("Content-Encoding = %q, want Compression none over the environment", got)
	}
}

func TestExportTimeout(t *testing.T) {
	near := func(got, want time.Duration) bool { return got > want-time.Second && got <= want }

	if got := exportOnce(t, Config{}).deadline; !near(got, 10*time.Second) {
		t.Errorf("export deadline in %s, want the 10s default", got)
	}
	t.Setenv("OTEL_EXPORTER_OTLP_TIMEOUT", "5000")
	if got := exportOnce(t, Config{}).deadline; !near(got, 5*time.Second) {
		t.Errorf("export deadline in %s, want 5s from OTEL_EXPORTER_OTLP_TIMEOUT", got)
	}
	t.Setenv("OTEL_EXPORTER_OTLP_PROFILES_TIMEOUT", "3000")
	if got := exportOnce(t, Config{}).deadline; !near(got, 3*time.Second) {
		t.Errorf("export deadline in %s, want 3s from the profiles variable", got)
	}
	if got := exportOnce(t, Config{Timeout: 2 * time.Second}).deadline; !near(got, 2*time.Second) {
		t.Errorf("export deadline in %s, want the configured 2s", got)
	}
}

func TestResource(t *testing.T) {
	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "service.name=from-attributes,deployment.environment.name=prod")
	t.Setenv("OTEL_SERVICE_NAME", " from-env ")

	first := exportOnce(t, Config{}).resource()
	if first["service.name"] != "from-env" || first["deployment.environment.name"] != "prod" {
		t.Errorf("resource = %v, want OTEL_SERVICE_NAME over OTEL_RESOURCE_ATTRIBUTES", first)
	}
	uuid := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	if !uuid.MatchString(first["service.instance.id"]) {
		t.Errorf("service.instance.id = %q, want a version 4 UUID", first["service.instance.id"])
	}

	second := exportOnce(t, Config{ResourceAttributes: map[string]string{"service.name": "from-config"}}).resource()
	if second["service.name"] != "from-config" {
		t.Errorf("service.name = %q, want Config over the environment", second["service.name"])
	}
	if second["service.instance.id"] != first["service.instance.id"] {
		t.Errorf("service.instance.id changed between profilers: %q, %q", first["service.instance.id"], second["service.instance.id"])
	}

	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "service.instance.id=pod-0")
	if got := exportOnce(t, Config{}).resource()["service.instance.id"]; got != "pod-0" {
		t.Errorf("service.instance.id = %q, want pod-0 from OTEL_RESOURCE_ATTRIBUTES", got)
	}
}
