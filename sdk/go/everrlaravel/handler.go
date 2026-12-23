package everrlaravel

import (
	"context"
	"log/slog"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"

	"go.laravel.com/config"
	"go.opentelemetry.io/otel/trace"
)

// exportHandler decides which of the application's log lines are exported
// and what they carry, then passes them to next:
//
//   - the application's own lines are exported as they are;
//   - Laravel's lines inside a span are held until the span ends, then
//     exported as Laravel's span event for the line describes them, which
//     keeps only safe fields and replaces an error's text with its summary
//     (a line with no event, such as a mail or SMS preview, stays local);
//   - Laravel's line for a reported failure becomes an exception record;
//   - Laravel's lines outside any span are exported below WARN with safe
//     fields, since a warning or error can quote an error's text;
//   - other modules' lines are exported at WARN and above, and the
//     OpenTelemetry SDK's never.
type exportHandler struct {
	pkg    *Package
	next   slog.Handler
	levels levels
}

func (h *exportHandler) Enabled(_ context.Context, level slog.Level) bool {
	return level >= h.levels.lowest
}

func (h *exportHandler) Handle(ctx context.Context, record slog.Record) error {
	pkg := packageOf(functionOf(record.PC))
	if record.Level < h.levels.of(pkg) {
		return nil
	}
	switch sourceOf(pkg) {
	case sourceSDK:
		return nil
	case sourceLibrary:
		if record.Level < slog.LevelWarn {
			return nil
		}
	case sourceFramework:
		return h.framework(ctx, record)
	}

	return h.next.Handle(unrecorded(ctx), record)
}

func (h *exportHandler) framework(ctx context.Context, record slog.Record) error {
	line := newLine(ctx, record, h.next)
	if h.pkg.spans.hold(line) {
		return nil
	}
	if line.failure != nil {
		return line.export(line.failure.kind, nil, "")
	}
	if record.Level >= slog.LevelWarn {
		return nil
	}

	return line.export(record.Message, safeAttrs(record), "")
}

func (h *exportHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &exportHandler{pkg: h.pkg, next: h.next.WithAttrs(attrs), levels: h.levels}
}

func (h *exportHandler) WithGroup(name string) slog.Handler {
	return &exportHandler{pkg: h.pkg, next: h.next.WithGroup(name), levels: h.levels}
}

// unrecorded returns ctx with its span replaced by a non-recording span with
// the same IDs. The exported record still links to the trace, while Laravel's
// web.LogHandler, which next uses for context attributes, doesn't add the
// line to the span a second time.
func unrecorded(ctx context.Context) context.Context {
	sc := trace.SpanContextFromContext(ctx)
	if !sc.IsValid() {
		return ctx
	}

	return trace.ContextWithSpanContext(ctx, sc)
}

// safeFields are the fields of Laravel's lines exported outside a span:
// IDs, counts, durations, statuses, and names.
var safeFields = map[string]bool{
	"action": true, "attempt": true, "batch": true, "channel": true, "duration_ms": true, "event": true,
	"exit_code": true, "id": true, "job": true, "mailer": true, "method": true, "program": true,
	"queue": true, "route": true, "socket_id": true, "status": true, "step": true, "store": true,
}

func safeAttrs(record slog.Record) []slog.Attr {
	var kept []slog.Attr
	record.Attrs(func(attr slog.Attr) bool {
		if value := attr.Value.Resolve(); safeFields[attr.Key] && value.Kind() != slog.KindAny && value.Kind() != slog.KindGroup {
			kept = append(kept, slog.Attr{Key: attr.Key, Value: value})
		}
		return true
	})

	return kept
}

type source int

const (
	sourceApp source = iota
	sourceFramework
	sourceLibrary
	sourceSDK
)

var mainModule = sync.OnceValue(func() string {
	info, _ := debug.ReadBuildInfo()
	if info == nil {
		return ""
	}

	return info.Main.Path
})

// sourceOf returns who wrote a line logged from pkg: the application, the
// framework, or another module.
func sourceOf(pkg string) source {
	inModule := func(module string) bool {
		return module != "" && (pkg == module || strings.HasPrefix(pkg, module+"/"))
	}
	switch {
	case pkg == "" || pkg == "main" || strings.HasSuffix(pkg, "_test"):
		return sourceApp
	case inModule("go.laravel.com"):
		return sourceFramework
	case inModule("go.opentelemetry.io"):
		return sourceSDK
	case inModule(mainModule()):
		return sourceApp
	}

	return sourceLibrary
}

func functionOf(pc uintptr) string {
	if pc == 0 {
		return ""
	}
	frame, _ := runtime.CallersFrames([]uintptr{pc}).Next()

	return frame.Function
}

// packageOf returns the import path of the package that defined the
// function named fn, such as "go.laravel.com/web".
func packageOf(fn string) string {
	// A generic function's type arguments may name other packages.
	fn, _, _ = strings.Cut(fn, "[")
	slash := strings.LastIndexByte(fn, '/')
	if dot := strings.IndexByte(fn[slash+1:], '.'); dot >= 0 {
		fn = fn[:slash+1+dot]
	}

	return strings.ReplaceAll(fn, "%2e", ".")
}

// levels applies LOG_LEVEL, including its per-package overrides such as
// info,app/orders=debug, the way Laravel's channels do.
type levels struct {
	base      slog.Level
	overrides map[string]slog.Level
	lowest    slog.Level
}

func newLevels(cfg config.Log) levels {
	l := levels{base: cfg.Level, overrides: cfg.Levels, lowest: cfg.Level}
	for _, level := range cfg.Levels {
		l.lowest = min(l.lowest, level)
	}

	return l
}

func (l levels) of(pkg string) slog.Level {
	if pkg == "" {
		return l.base
	}
	if level, ok := l.overrides[pkg]; ok {
		return level
	}
	need, longest := l.base, 0
	for pattern, level := range l.overrides {
		if len(pattern) > longest && strings.HasSuffix(pkg, "/"+pattern) {
			need, longest = level, len(pattern)
		}
	}

	return need
}
