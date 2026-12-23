package everrlaravel

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"strings"

	"go.laravel.com/config"
	"go.laravel.com/web"

	"github.com/everr-labs/everr/sdk/go/profiler"
	"go.opentelemetry.io/contrib/bridges/otelslog"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	otellog "go.opentelemetry.io/otel/log"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

const scope = "github.com/everr-labs/everr/sdk/go/everrlaravel"

// start builds the exporters from the OTEL_* variables Laravel reads for its
// traces. It starts nothing when no logs endpoint is set. Laravel's own log
// lines are read from span events, so spans are recorded whenever logs are
// exported, and exported when Laravel has a traces endpoint.
func (p *Package) start(env *config.Env, cfg *config.Config) error {
	if env.Bool("OTEL_SDK_DISABLED", false) && p.logExporter == nil {
		return nil
	}
	logExporter := p.logExporter
	if logExporter == nil {
		endpoint, err := signalEndpoint(env, "LOGS", "/v1/logs")
		if err != nil || endpoint == "" {
			return err
		}
		headers, err := otlpHeaders(env, "OTEL_EXPORTER_OTLP_LOGS_HEADERS")
		if err != nil {
			return err
		}
		if logExporter, err = otlploghttp.New(context.Background(),
			otlploghttp.WithEndpointURL(endpoint),
			otlploghttp.WithHeaders(headers),
		); err != nil {
			return fmt.Errorf("everrlaravel: %w", err)
		}
	}
	res := serviceResource(cfg)
	var processor sdklog.Processor = sdklog.NewBatchProcessor(logExporter)
	if p.logExporter != nil {
		processor = sdklog.NewSimpleProcessor(logExporter)
	}
	p.logs = sdklog.NewLoggerProvider(sdklog.WithResource(res), sdklog.WithProcessor(fatalText{processor}))
	p.out = web.LogHandler(withoutTraceIDs{otelslog.NewHandler(scope, otelslog.WithLoggerProvider(p.logs))})

	limits := sdktrace.NewSpanLimits()
	// Laravel's lines are read from span events, so a long job keeps more.
	limits.EventCountLimit = max(limits.EventCountLimit, 1024)
	options := []sdktrace.TracerProviderOption{
		sdktrace.WithResource(res),
		sdktrace.WithSampler(recordAll{sampler(cfg.Tracing)}),
		sdktrace.WithRawSpanLimits(limits),
		sdktrace.WithSpanProcessor(&p.spans),
	}
	if p.spanExporter != nil {
		options = append(options, sdktrace.WithSyncer(p.spanExporter))
	} else if cfg.Tracing.Endpoint != "" {
		exporter, err := otlptracehttp.New(context.Background(),
			otlptracehttp.WithEndpointURL(cfg.Tracing.Endpoint),
			otlptracehttp.WithHeaders(cfg.Tracing.Headers),
		)
		if err != nil {
			return fmt.Errorf("everrlaravel: %w", err)
		}
		options = append(options, sdktrace.WithBatcher(warnedExporter{exporter}))
	}
	p.spans.pkg = p
	p.traces = sdktrace.NewTracerProvider(options...)
	p.tracer = p.traces

	return p.startProfiler(env, cfg)
}

// startProfiler profiles the CPU and heap, and labels each sampled span's
// goroutines so profiles link to traces. OTEL_PROFILES_EXPORTER=none turns
// it off.
func (p *Package) startProfiler(env *config.Env, cfg *config.Config) error {
	endpoint, err := signalEndpoint(env, "PROFILES", "/v1development/profiles")
	if err != nil || endpoint == "" {
		return err
	}
	headers, err := otlpHeaders(env, "OTEL_EXPORTER_OTLP_PROFILES_HEADERS")
	if err != nil {
		return err
	}
	if p.profiler, err = profiler.Start(profiler.Config{
		Endpoint:           endpoint,
		Headers:            headers,
		ServiceName:        serviceName(cfg),
		ResourceAttributes: cfg.Tracing.ResourceAttributes,
	}); err != nil {
		return fmt.Errorf("everrlaravel: %w", err)
	}
	p.tracer = profiler.TracerProvider(p.traces)

	return nil
}

// signalEndpoint returns the full OTLP/HTTP URL of a signal, from its own
// variable or from the base endpoint with path appended, as Laravel reads
// the traces endpoint. It's empty when the signal's exporter is none.
func signalEndpoint(env *config.Env, signal, path string) (string, error) {
	if strings.EqualFold(env.String("OTEL_"+signal+"_EXPORTER", "otlp"), "none") {
		return "", nil
	}
	name := "OTEL_EXPORTER_OTLP_" + signal + "_ENDPOINT"
	if endpoint := env.String(name, ""); endpoint != "" {
		return endpoint, checkEndpoint(name, endpoint)
	}
	if base := env.String("OTEL_EXPORTER_OTLP_ENDPOINT", ""); base != "" {
		return strings.TrimRight(base, "/") + path, checkEndpoint("OTEL_EXPORTER_OTLP_ENDPOINT", base)
	}

	return "", nil
}

func checkEndpoint(name, value string) error {
	u, err := url.Parse(value)
	if err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("everrlaravel: %s isn't an http or https URL, such as http://localhost:4318", name)
	}

	return nil
}

// otlpHeaders merges OTEL_EXPORTER_OTLP_HEADERS and then the signal's own
// variable, decoding values as Laravel does.
func otlpHeaders(env *config.Env, signal string) (map[string]string, error) {
	headers := map[string]string{}
	for _, name := range []string{"OTEL_EXPORTER_OTLP_HEADERS", signal} {
		for pair := range strings.SplitSeq(env.String(name, ""), ",") {
			if strings.TrimSpace(pair) == "" {
				continue
			}
			key, raw, ok := strings.Cut(pair, "=")
			value, err := url.PathUnescape(strings.TrimSpace(raw))
			if key = strings.TrimSpace(key); !ok || key == "" || err != nil {
				return nil, fmt.Errorf("everrlaravel: %s isn't a list of key=value pairs, such as x-api-key=secret", name)
			}
			headers[key] = value
		}
	}

	return headers, nil
}

// serviceName is the service.name Laravel gives its traces.
func serviceName(cfg *config.Config) string {
	return cmp.Or(cfg.Tracing.ServiceName, cfg.Tracing.ResourceAttributes["service.name"], cfg.App.Name)
}

// serviceResource is the resource Laravel gives its traces.
func serviceResource(cfg *config.Config) *resource.Resource {
	var attrs []attribute.KeyValue
	for key, value := range cfg.Tracing.ResourceAttributes {
		attrs = append(attrs, attribute.String(key, value))
	}
	custom := resource.NewSchemaless(append(attrs, attribute.String("service.name", serviceName(cfg)))...)
	merged, err := resource.Merge(resource.Default(), custom)
	if err != nil {
		return custom
	}

	return merged
}

// sampler is the sampler Laravel builds from OTEL_TRACES_SAMPLER.
func sampler(cfg config.Tracing) sdktrace.Sampler {
	ratio := sdktrace.TraceIDRatioBased(cfg.SamplerRatio)
	switch cfg.Sampler {
	case "always_on":
		return sdktrace.AlwaysSample()
	case "always_off":
		return sdktrace.NeverSample()
	case "traceidratio":
		return ratio
	case "parentbased_always_off":
		return sdktrace.ParentBased(sdktrace.NeverSample())
	case "parentbased_traceidratio":
		return sdktrace.ParentBased(ratio)
	}

	return sdktrace.ParentBased(sdktrace.AlwaysSample())
}

// recordAll records the spans its sampler drops, without exporting them, so
// Laravel's log lines in a trace that isn't sampled still reach their span's
// events, and from there the logs.
type recordAll struct{ sdktrace.Sampler }

func (s recordAll) ShouldSample(params sdktrace.SamplingParameters) sdktrace.SamplingResult {
	result := s.Sampler.ShouldSample(params)
	if result.Decision == sdktrace.Drop {
		result.Decision = sdktrace.RecordOnly
	}

	return result
}

func (s recordAll) Description() string {
	return "RecordAll{" + s.Sampler.Description() + "}"
}

// warnedExporter logs a failed export as a warning and keeps the app
// running, as Laravel's own trace exporter does.
type warnedExporter struct{ sdktrace.SpanExporter }

func (e warnedExporter) ExportSpans(ctx context.Context, spans []sdktrace.ReadOnlySpan) error {
	if err := e.SpanExporter.ExportSpans(ctx, spans); err != nil {
		slog.WarnContext(ctx, "tracing spans couldn't be exported", "error", err, "spans", len(spans))
	}

	return nil
}

// withoutTraceIDs drops the trace_id and span_id attributes that
// web.LogHandler adds, since a log record carries its trace context in its
// own fields.
type withoutTraceIDs struct{ slog.Handler }

func (h withoutTraceIDs) Handle(ctx context.Context, record slog.Record) error {
	kept := slog.NewRecord(record.Time, record.Level, record.Message, record.PC)
	record.Attrs(func(attr slog.Attr) bool {
		if attr.Key != "trace_id" && attr.Key != "span_id" {
			kept.AddAttrs(attr)
		}
		return true
	})

	return h.Handler.Handle(ctx, kept)
}

func (h withoutTraceIDs) WithAttrs(attrs []slog.Attr) slog.Handler {
	return withoutTraceIDs{h.Handler.WithAttrs(attrs)}
}

func (h withoutTraceIDs) WithGroup(name string) slog.Handler {
	return withoutTraceIDs{h.Handler.WithGroup(name)}
}

// fatalText names the FATAL severity, which slog has no level name for: the
// slog bridge would call it ERROR+4.
type fatalText struct{ sdklog.Processor }

func (p fatalText) OnEmit(ctx context.Context, record *sdklog.Record) error {
	if record.Severity() >= otellog.SeverityFatal {
		record.SetSeverityText("FATAL")
	}

	return p.Processor.OnEmit(ctx, record)
}
