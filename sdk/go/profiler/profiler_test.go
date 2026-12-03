package profiler

import (
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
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
	// The cancelled export returns right away, then the loop releases the
	// CPU profile.
	deadline := time.Now().Add(5 * time.Second)
	for pprof.StartCPUProfile(io.Discard) != nil {
		if time.Now().After(deadline) {
			t.Fatal("CPU profile still held after the export was cancelled")
		}
		time.Sleep(10 * time.Millisecond)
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
	p, err := Start(Config{EndpointURL: "http://collector.invalid", Interval: time.Hour, DisableCPU: true, HTTPClient: &http.Client{Transport: transport}})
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
