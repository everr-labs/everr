// Package everrlaravel sends a Laravel Go application's traces, logs,
// errors, and CPU and heap profiles to Everr over OTLP.
//
// Replace laravel.Run with [Run] in main.go:
//
//	func main() {
//		everrlaravel.Run(bootstrap.Options())
//	}
//
// Everything goes to the endpoint Laravel's traces go to, read from the same
// OTEL_* variables, under the same service. Each failure Laravel reports (a
// request, job, command, scheduled task, or background task that failed or
// panicked) becomes one exception record, which Everr groups on its Errors
// page.
package everrlaravel

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"

	"go.laravel.com"

	"github.com/everr-labs/everr/sdk/go/profiler"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
	"go.opentelemetry.io/otel/trace/embedded"
	"go.opentelemetry.io/otel/trace/noop"
)

// Run is laravel.Run with Everr installed: [New] is added to the packages
// and is the application's tracer provider, so App.Close flushes its traces,
// logs, and profiles before the process exits.
func Run(options laravel.Options) {
	everr := New()
	options.Packages = append(slices.Clip(options.Packages), everr)
	options.TracerProvider = everr
	laravel.Run(options)
}

// Package exports traces, logs, errors, and profiles. An application that
// calls laravel.New itself lists it in laravel.Options.Packages and sets it
// as laravel.Options.TracerProvider:
//
//	everr := everrlaravel.New()
//	options.Packages = append(options.Packages, everr)
//	options.TracerProvider = everr
type Package struct {
	embedded.TracerProvider

	// Tests replace the OTLP exporters.
	logExporter  sdklog.Exporter
	spanExporter sdktrace.SpanExporter

	once     sync.Once
	err      error
	logs     *sdklog.LoggerProvider
	traces   *sdktrace.TracerProvider
	tracer   trace.TracerProvider
	profiler *profiler.Profiler
	// out adds Laravel's context attributes to a record and exports it.
	out   slog.Handler
	spans openSpans
}

// New returns the package. It exports nothing while no OTLP endpoint is set,
// as Laravel's traces don't.
func New() *Package {
	return &Package{}
}

// Register starts the exporters and installs the log handler. Laravel can
// call it more than once, so the exporters start on the first call only.
func (p *Package) Register(app *laravel.Registrar) error {
	p.once.Do(func() { p.err = p.start(app.Env(), app.Config()) })
	if p.err != nil || p.logs == nil {
		return p.err
	}

	levels := newLevels(app.Config().Log)
	app.LogHandler(func(next slog.Handler) slog.Handler {
		return slog.NewMultiHandler(next, &exportHandler{pkg: p, next: p.out, levels: levels})
	})

	return nil
}

// Tracer returns the tracer Laravel creates its spans with.
func (p *Package) Tracer(name string, options ...trace.TracerOption) trace.Tracer {
	if p.tracer == nil {
		return noop.NewTracerProvider().Tracer(name, options...)
	}

	return p.tracer.Tracer(name, options...)
}

// Shutdown exports what is buffered and stops the exporters and the
// profiler. App.Close calls it.
func (p *Package) Shutdown(ctx context.Context) error {
	var errs []error
	if p.traces != nil {
		// Spans first: ending them exports the log lines they hold.
		errs = append(errs, p.traces.Shutdown(ctx))
	}
	if p.logs != nil {
		errs = append(errs, p.logs.Shutdown(ctx))
	}
	if p.profiler != nil {
		errs = append(errs, p.profiler.Stop(ctx))
	}

	return errors.Join(errs...)
}
