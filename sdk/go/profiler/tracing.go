package profiler

import (
	"context"
	"runtime/pprof"

	"go.opentelemetry.io/otel/trace"
)

// TracerProvider wraps tp so that while a sampled span is active on a
// goroutine, the goroutine carries trace_id and span_id pprof labels. CPU
// samples taken under those labels are exported with a link to the span.
// Goroutines started inside the span inherit the labels.
//
// The span's labels are added to those of the context passed to Start, and
// End must be called on the goroutine that started the span: it resets the
// goroutine's labels to those of that context. Start spans from the context
// that carries any pprof.Do labels, or they are dropped.
//
//	otel.SetTracerProvider(profiler.TracerProvider(sdkTracerProvider))
func TracerProvider(tp trace.TracerProvider) trace.TracerProvider {
	return &tracerProvider{TracerProvider: tp}
}

type tracerProvider struct {
	trace.TracerProvider
}

func (p *tracerProvider) Tracer(name string, opts ...trace.TracerOption) trace.Tracer {
	return &tracer{Tracer: p.TracerProvider.Tracer(name, opts...), provider: p}
}

type tracer struct {
	trace.Tracer
	provider *tracerProvider
}

func (t *tracer) Start(parent context.Context, name string, opts ...trace.SpanStartOption) (context.Context, trace.Span) {
	ctx, span := t.Tracer.Start(parent, name, opts...)
	// Every span is wrapped, so tracers from span.TracerProvider() label too.
	wrapped := &labeledSpan{Span: span, provider: t.provider}
	sc := span.SpanContext()
	// An unsampled span is never exported, so a link to it would dangle.
	if sc.IsValid() && sc.IsSampled() {
		ctx = pprof.WithLabels(ctx, pprof.Labels(traceIDLabel, sc.TraceID().String(), spanIDLabel, sc.SpanID().String()))
		pprof.SetGoroutineLabels(ctx)
		wrapped.parent = parent
	}
	return trace.ContextWithSpan(ctx, wrapped), wrapped
}

type labeledSpan struct {
	trace.Span
	provider *tracerProvider
	// parent holds the labels to restore on End, nil when the span set none.
	parent context.Context
}

func (s *labeledSpan) End(opts ...trace.SpanEndOption) {
	s.Span.End(opts...)
	if s.parent != nil {
		pprof.SetGoroutineLabels(s.parent)
	}
}

func (s *labeledSpan) TracerProvider() trace.TracerProvider {
	return s.provider
}
