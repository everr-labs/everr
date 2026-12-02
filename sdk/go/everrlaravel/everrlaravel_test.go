package everrlaravel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"go.laravel.com"
	"go.laravel.com/config"
	"go.laravel.com/laraveltest"
	"go.laravel.com/mail"
	"go.laravel.com/routing"
	"go.laravel.com/web"

	"go.opentelemetry.io/otel/attribute"
	otellog "go.opentelemetry.io/otel/log"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

type exported struct {
	body     string
	severity otellog.Severity
	text     string
	traced   bool
	attrs    map[string]string
}

type memoryExporter struct {
	mu      sync.Mutex
	records []exported
}

func (e *memoryExporter) Export(_ context.Context, records []sdklog.Record) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, r := range records {
		attrs := map[string]string{}
		r.WalkAttributes(func(kv attribute.KeyValue) bool {
			attrs[string(kv.Key)] = kv.Value.Emit()
			return true
		})
		e.records = append(e.records, exported{r.Body().AsString(), r.Severity(), r.SeverityText(), r.TraceID().IsValid(), attrs})
	}

	return nil
}

func (*memoryExporter) Shutdown(context.Context) error   { return nil }
func (*memoryExporter) ForceFlush(context.Context) error { return nil }

func (e *memoryExporter) exceptions() []exported {
	e.mu.Lock()
	defer e.mu.Unlock()
	var found []exported
	for _, r := range e.records {
		if r.attrs["exception.type"] != "" {
			found = append(found, r)
		}
	}

	return found
}

func (e *memoryExporter) contains(text string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, r := range e.records {
		if strings.Contains(r.body, text) {
			return true
		}
		for _, value := range r.attrs {
			if strings.Contains(value, text) {
				return true
			}
		}
	}

	return false
}

func (e *memoryExporter) withBody(body string) []exported {
	e.mu.Lock()
	defer e.mu.Unlock()
	var found []exported
	for _, r := range e.records {
		if r.body == body {
			found = append(found, r)
		}
	}

	return found
}

func newApp(t *testing.T, routes func(route *routing.Router), with ...laraveltest.Option) (*laraveltest.Client, *memoryExporter, *tracetest.InMemoryExporter) {
	t.Helper()
	logs, spans := &memoryExporter{}, tracetest.NewInMemoryExporter()
	everr := &Package{logExporter: logs, spanExporter: spans}
	previous := slog.Default()
	t.Cleanup(func() { slog.SetDefault(previous) })
	client := laraveltest.New(t, laravel.Options{
		Packages:       []laravel.Package{everr},
		TracerProvider: everr,
		// App.Run makes the application's logger the default; tests don't
		// call it.
		LogHandler: func(next slog.Handler, _ *config.Env) (slog.Handler, error) {
			slog.SetDefault(slog.New(next))
			return next, nil
		},
		Middleware: func(m *laravel.Middleware, _ *config.Config) {
			m.Web.Append(RouteHeader{})
			m.API.Append(RouteHeader{})
		},
		Routes: laravel.Routes{
			Web: func(route *routing.Router, _ *config.Config) { routes(route) },
		},
	}, with...)

	return client, logs, spans
}

func TestFailedRequestIsOneException(t *testing.T) {
	client, logs, _ := newApp(t, func(route *routing.Router) {
		route.Get("/orders/{order}/charge", func(r *web.Request) *web.Response {
			return web.Fail(fmt.Errorf("charging order: %w", errors.New("card declined")))
		})
	})

	client.Get("/orders/42/charge").AssertServerError()

	exceptions := logs.exceptions()
	if len(exceptions) != 1 {
		t.Fatalf("got %d exception records, want 1: %+v", len(exceptions), exceptions)
	}
	got := exceptions[0]
	if got.severity != otellog.SeverityError || !got.traced {
		t.Errorf("severity %v, traced %v; want ERROR in a trace", got.severity, got.traced)
	}
	if got.attrs["exception.type"] != "*errors.errorString" || got.attrs["exception.message"] != "charging order: card declined" {
		t.Errorf("exception = %q %q", got.attrs["exception.type"], got.attrs["exception.message"])
	}
	if !strings.HasPrefix(got.attrs["exception.stacktrace"], "at ") || !strings.Contains(got.attrs["exception.stacktrace"], "everrlaravel_test.go:") {
		t.Errorf("exception.stacktrace = %q, want the failing line", got.attrs["exception.stacktrace"])
	}
	if !strings.HasPrefix(got.attrs["error.fingerprint"], "*errors.errorString everrlaravel/everrlaravel_test.go:") {
		t.Errorf("error.fingerprint = %q", got.attrs["error.fingerprint"])
	}
	if lines := logs.withBody("charging order: card declined"); len(lines) != 1 {
		t.Errorf("got %d records about the failure, want only the exception", len(lines))
	}
}

func TestPanicIsOneFatalException(t *testing.T) {
	client, logs, _ := newApp(t, func(route *routing.Router) {
		route.Get("/boom", func(r *web.Request) *web.Response { panic("boom") })
	})

	client.Get("/boom").AssertServerError()

	exceptions := logs.exceptions()
	if len(exceptions) != 1 {
		t.Fatalf("got %d exception records, want 1", len(exceptions))
	}
	if got := exceptions[0]; got.severity != otellog.SeverityFatal || got.text != "FATAL" || !strings.Contains(got.attrs["exception.stacktrace"], "goroutine") {
		t.Errorf("severity %v, stacktrace %q; want FATAL with the panic's stack", got.severity, got.attrs["exception.stacktrace"])
	}
}

func TestFrameworkErrorIsSummarized(t *testing.T) {
	var original string
	client, logs, _ := newApp(t, func(route *routing.Router) {
		route.Get("/import", func(r *web.Request) *web.Response {
			var total int
			err := json.Unmarshal([]byte(`"sk-live-1234567890"`), &total)
			original = err.Error()
			return web.Fail(fmt.Errorf("importing: %w", err))
		})
	})

	client.Get("/import").AssertServerError()

	exceptions := logs.exceptions()
	if len(exceptions) != 1 {
		t.Fatalf("got %d exception records, want 1", len(exceptions))
	}
	if got := exceptions[0]; got.attrs["exception.message"] != "JSON error" || got.attrs["error.type"] != "json" {
		t.Errorf("exception.message %q, error.type %q; want the JSON error's summary", got.attrs["exception.message"], got.attrs["error.type"])
	}
	if logs.contains(original) {
		t.Errorf("the JSON error's text %q was exported", original)
	}
}

func TestApplicationLinesKeepTheirFields(t *testing.T) {
	client, logs, _ := newApp(t, func(route *routing.Router) {
		route.Get("/orders", func(r *web.Request) *web.Response {
			slog.InfoContext(r, "orders listed", "count", 3, "url", "https://example.com/?key=abc")
			return web.Text("ok")
		})
	})

	client.Get("/orders").AssertOK()

	lines := logs.withBody("orders listed")
	if len(lines) != 1 {
		t.Fatalf("got %d records of the application's line, want 1", len(lines))
	}
	line := lines[0]
	if line.attrs["count"] != "3" || line.attrs["url"] == "" || !line.traced || line.attrs["request_id"] == "" {
		t.Errorf("line = %+v, want its fields, a request ID, and its trace", line)
	}
	if line.attrs["trace_id"] != "" {
		t.Errorf("trace_id is an attribute as well as the record's trace context")
	}
}

func TestRouteHeader(t *testing.T) {
	client, _, _ := newApp(t, func(route *routing.Router) {
		route.Get("/orders/{order}", func(r *web.Request) *web.Response { return web.Text("ok") })
	})

	client.Get("/orders/42").AssertHeader("x-everr-route", "/orders/{order}")
	client.Get("/missing").AssertHeaderMissing("x-everr-route")
}

func TestNothingIsExportedWithoutAnEndpoint(t *testing.T) {
	everr := New()
	client := laraveltest.New(t, laravel.Options{Packages: []laravel.Package{everr}})

	client.Get("/").AssertNotFound()
	if everr.logs != nil || everr.traces != nil || everr.profiler != nil {
		t.Error("the package started an exporter without an OTLP endpoint")
	}
}

// A main package's functions name their package main, not the module.
func TestMainPackageIsTheApplication(t *testing.T) {
	if got := sourceOf(packageOf("main.main.func1")); got != sourceApp {
		t.Errorf("source of package main = %v, want the application", got)
	}
}

// Laravel's lines are read from span events, so a trace the sampler drops
// is still recorded, and its failure still reported, but not exported.
func TestUnsampledFailureIsReported(t *testing.T) {
	client, logs, spans := newApp(t, func(route *routing.Router) {
		route.Get("/charge", func(r *web.Request) *web.Response { return web.Fail(errors.New("card declined")) })
	}, laraveltest.Env(map[string]string{"OTEL_TRACES_SAMPLER": "always_off"}))

	client.Get("/charge").AssertServerError()

	if got := logs.exceptions(); len(got) != 1 || got[0].attrs["exception.message"] != "card declined" {
		t.Errorf("exceptions = %+v, want the failure", got)
	}
	if got := spans.GetSpans(); len(got) != 0 {
		t.Errorf("exported %d spans of a trace the sampler dropped", len(got))
	}
}

func TestProfilesAreExported(t *testing.T) {
	var mu sync.Mutex
	var posts []string
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		posts = append(posts, r.Method+" "+r.URL.Path)
	}))
	t.Cleanup(collector.Close)
	logs, spans := &memoryExporter{}, tracetest.NewInMemoryExporter()
	everr := &Package{logExporter: logs, spanExporter: spans}
	client := laraveltest.New(t, laravel.Options{
		Packages:       []laravel.Package{everr},
		TracerProvider: everr,
		Routes: laravel.Routes{Web: func(route *routing.Router, _ *config.Config) {
			route.Get("/", func(r *web.Request) *web.Response { return web.Text("ok") })
		}},
	}, laraveltest.Env(map[string]string{
		"OTEL_SDK_DISABLED":                    "false",
		"OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT": collector.URL + "/v1development/profiles",
	}))

	client.Get("/").AssertOK()
	if err := everr.Shutdown(t.Context()); err != nil {
		t.Fatal(err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(posts) == 0 || posts[0] != "POST /v1development/profiles" {
		t.Errorf("profile exports = %v, want a POST to the profiles endpoint on shutdown", posts)
	}
}

// Laravel keeps the log mail transport's preview out of its span events,
// since it quotes addresses and content, so it stays local.
func TestMailPreviewStaysLocal(t *testing.T) {
	client, logs, _ := newApp(t, func(route *routing.Router) {
		route.Get("/notify", func(r *web.Request) *web.Response {
			email := &mail.Email{To: []mail.Address{mail.Addr("jane@example.com")}, Subject: "Your order", Text: "Hello"}
			if err := (mail.LogTransport{}).Send(r, email); err != nil {
				return web.Fail(err)
			}
			slog.InfoContext(r, "customer notified")
			return web.Text("ok")
		})
	})

	client.Get("/notify").AssertOK()

	if len(logs.withBody("customer notified")) != 1 {
		t.Fatal("the application's line wasn't exported")
	}
	if logs.contains("jane@example.com") || logs.contains("mail logged") {
		t.Error("the mail preview was exported")
	}
}
