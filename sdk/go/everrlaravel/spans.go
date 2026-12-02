package everrlaravel

import (
	"context"
	"log/slog"
	"path/filepath"
	"sync"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
)

// levelFatal is exported with the FATAL severity.
const levelFatal = slog.LevelError + 4

// A line is one of Laravel's log lines, waiting for its span to end.
type line struct {
	ctx    context.Context
	record slog.Record
	out    slog.Handler
	// failure is set on the line Laravel logs for a reported failure.
	failure *failure
}

// A failure is what Laravel's line for a reported failure says about it:
// the error's Go type, the file and line that failed, and a panic's stack.
type failure struct {
	kind, location, stack string
}

func newLine(ctx context.Context, record slog.Record, out slog.Handler) *line {
	l := &line{ctx: ctx, record: record, out: out}
	if record.Level < slog.LevelError {
		return l
	}
	var f failure
	record.Attrs(func(attr slog.Attr) bool {
		switch attr.Key {
		case "type":
			f.kind = attr.Value.String()
		case "location":
			f.location = attr.Value.String()
		case "stack":
			f.stack = attr.Value.String()
		}
		return true
	})
	if f.kind != "" && f.location != "" {
		l.failure = &f
	}

	return l
}

// export sends the line with message and attrs. A failure is sent as an
// exception record, with errorType as error.type when it's known.
func (l *line) export(message string, attrs []slog.Attr, errorType string) error {
	level := l.record.Level
	if f := l.failure; f != nil {
		stacktrace := "at " + f.location
		if f.stack != "" {
			level, stacktrace = levelFatal, f.stack
		}
		attrs = append(attrs,
			slog.String("exception.type", f.kind),
			slog.String("exception.message", message),
			slog.String("exception.stacktrace", stacktrace),
			slog.String("error.fingerprint", f.kind+" "+shortLocation(f.location)),
		)
		if errorType != "" {
			attrs = append(attrs, slog.String("error.type", errorType))
		}
	}
	record := slog.NewRecord(l.record.Time, level, message, l.record.PC)
	record.AddAttrs(attrs...)

	return l.out.Handle(unrecorded(l.ctx), record)
}

// shortLocation keeps a location's file name and its directory, so the
// fingerprint doesn't change with the path the binary was built at.
func shortLocation(location string) string {
	dir, file := filepath.Split(location)

	return filepath.Join(filepath.Base(dir), file)
}

// openSpans is a span processor that holds Laravel's log lines until their
// span ends, then exports each as Laravel's span event for it says.
type openSpans struct {
	pkg *Package

	mu   sync.Mutex
	open map[trace.SpanID][]*line
}

func (s *openSpans) OnStart(_ context.Context, span sdktrace.ReadWriteSpan) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.open == nil {
		s.open = map[trace.SpanID][]*line{}
	}
	s.open[span.SpanContext().SpanID()] = nil
}

// hold keeps l until its span ends. It reports false when l isn't in a
// span this provider started.
func (s *openSpans) hold(l *line) bool {
	id := trace.SpanContextFromContext(l.ctx).SpanID()
	s.mu.Lock()
	defer s.mu.Unlock()
	lines, ok := s.open[id]
	if ok {
		s.open[id] = append(lines, l)
	}

	return ok
}

func (s *openSpans) OnEnd(span sdktrace.ReadOnlySpan) {
	id := span.SpanContext().SpanID()
	s.mu.Lock()
	lines := s.open[id]
	delete(s.open, id)
	s.mu.Unlock()
	if len(lines) == 0 {
		return
	}

	events := span.Events()
	used := make([]bool, len(events))
	errorType := failedType(span)
	for _, l := range lines {
		i := eventFor(events, used, l.record.Time)
		if i < 0 {
			// Laravel keeps the line out of its span events, or the span
			// ran out of events: the line stays local.
			if l.failure != nil {
				_ = l.export(l.failure.kind, nil, "")
			}
			continue
		}
		used[i] = true
		event := events[i]
		kind := ""
		if span.Status().Description == event.Name {
			kind = errorType
		}
		_ = l.export(event.Name, eventAttrs(event.Attributes, l.failure != nil), kind)
	}
}

func (*openSpans) Shutdown(context.Context) error   { return nil }
func (*openSpans) ForceFlush(context.Context) error { return nil }

// eventFor returns the index of the first unused event recorded at t, which
// is when Laravel adds a line's event, or -1.
func eventFor(events []sdktrace.Event, used []bool, t time.Time) int {
	for i, event := range events {
		if !used[i] && event.Time.Equal(t) {
			return i
		}
	}

	return -1
}

// failedType returns the error.type of a failed span.
func failedType(span sdktrace.ReadOnlySpan) string {
	if span.Status().Code != codes.Error {
		return ""
	}
	for _, attr := range span.Attributes() {
		if attr.Key == "error.type" {
			return attr.Value.Emit()
		}
	}

	return ""
}

// eventAttrs returns a span event's attributes as a log record's, without
// the level, which is the record's severity. A failure's stack is its
// exception.stacktrace instead.
func eventAttrs(attrs []attribute.KeyValue, failed bool) []slog.Attr {
	kept := make([]slog.Attr, 0, len(attrs))
	for _, attr := range attrs {
		if attr.Key == "level" || failed && attr.Key == "stack" {
			continue
		}
		kept = append(kept, slog.Any(string(attr.Key), attr.Value.AsInterface()))
	}

	return kept
}
