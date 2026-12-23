# Laravel Go Instrumentation

Use this rule when `go.mod` requires `go.laravel.com`. It replaces the generic Go setup and the Go section of [Profiles](profiles.md): `everrlaravel` is Laravel's tracer provider, and it exports logs, errors, and profiles too. Do not add another tracer provider, a global `otel.SetTracerProvider`, a hand-written `slog` exporter, or a second `profiler.Start`.

## What Laravel Covers

With an endpoint set, Laravel exports spans for requests, database queries and transactions, cache and Redis operations, outgoing HTTP, queued jobs, workflows, scheduled tasks, ticks, background tasks, mail, SMS, and console commands. They follow the semantic conventions (`http.route`, `db.query.text`, `messaging.system`, ...). Trace context flows through W3C `traceparent`, from a request into the jobs it dispatches, and into child processes.

Laravel keeps log lines local and records failures only on spans, and it has no profiler. `everrlaravel` adds all three, so do not write a log exporter, an `Errors.Report` hook that sends errors to Everr, or a profiler setup.

## Setup

1. Add the module:

   ```bash
   go get github.com/everr-labs/everr/sdk/go/everrlaravel
   ```

2. Replace `laravel.Run` in `main.go`. `everrlaravel.Run` adds the package and makes it the tracer provider, so Laravel's shutdown flushes traces, logs, and profiles. Remove any `TracerProvider` the options set: Laravel's own log lines and the error messages are read from the package's spans.

   ```go
   import "github.com/everr-labs/everr/sdk/go/everrlaravel"

   func main() {
   	everrlaravel.Run(bootstrap.Options())
   }
   ```

   An app that calls `laravel.New` itself adds one `everrlaravel.New()` value to `laravel.Options.Packages` and sets it as `laravel.Options.TracerProvider`.

## Browser Route Templates

When the app has a browser half instrumented with `@everr/otel-web` (see [Browser](browser.md)), wire both route sources. Laravel's routes live in Go, so the browser can't derive templates itself.

- **Requests:** append `everrlaravel.RouteHeader{}` to the web and API middleware stacks in `bootstrap/app.go`. Every response then carries `x-everr-route` with the matched route, such as `/api/orders/{id}`, which `network()` uses for the span name and `url.template`. Register no `request` resolver. For cross-origin API calls, add `x-everr-route` to `Access-Control-Expose-Headers`.

  ```go
  Middleware: func(m *laravel.Middleware, cfg *config.Config) {
  	// ...
  	m.Web.Append(everrlaravel.RouteHeader{})
  	m.API.Append(everrlaravel.RouteHeader{})
  },
  ```

- **Pages (Inertia):** share the route from the `share` function of `inertia.Middleware`, then register a `page` resolver that reads it from Inertia's page objects.

```go
// bootstrap/app.go
func share(r *web.Request) (inertia.Props, error) {
	return inertia.Props{
		// ...
		"everrRoute": r.Route().URI,
	}, nil
}
```

```ts
// resources/js/telemetry.ts, imported first in resources/js/app.tsx
import { setRouteResolver } from "@everr/otel-web";

type InertiaPage = { url: string; props?: { everrRoute?: unknown } };
const patterns = new Map<string, string>();

function remember(page: InertiaPage | null | undefined): void {
  const route = page?.props?.everrRoute;
  if (page && typeof route === "string" && route !== "") {
    patterns.set(new URL(page.url, window.location.origin).pathname, route);
  }
}

// The first page is in the HTML: a JSON script in Inertia 3, a `data-page` attribute before.
const initial = document.querySelector("[data-page]");
if (initial) {
  const json =
    initial instanceof HTMLScriptElement ? initial.textContent : initial.getAttribute("data-page");
  remember(JSON.parse(json ?? "null"));
}

// Learn every page Inertia visits, even one that sends no record while it's current.
document.addEventListener("inertia:navigate", (event) => {
  remember((event as CustomEvent<{ page: InertiaPage }>).detail.page);
});

setRouteResolver({
  page: (url) => {
    // A visit pushes the new page to history before the SDK records its page view.
    remember(window.history.state?.page);
    return patterns.get(new URL(url).pathname);
  },
});
```

The resolver needs both sources: Inertia's `navigate` event fires after the SDK records the page view, so the resolver also reads `history.state.page`, and the event catches pages that send no record while current, whose web vitals can arrive after the user has left. With Inertia's `encryptHistory` on, that state is encrypted, so page views after the first miss their pattern, while the page's other records get it from the event. A page rendered without Inertia gets none.

## Env vars

Laravel reads these from `.env`. Keep them out of `config` code and out of committed files.

Local development or test:

```ini
OTEL_EXPORTER_OTLP_ENDPOINT=<otlp-url-from-status>
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=local
```

Remote ingest, only for environments selected for remote export:

```ini
OTEL_EXPORTER_OTLP_ENDPOINT=<ingestEndpoint-from-cloud-status>
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<ingest-key>
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production
```

- Use the base endpoint. The package appends `/v1/traces`, `/v1/logs`, and `/v1development/profiles`. `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` and `OTEL_EXPORTER_OTLP_<SIGNAL>_HEADERS` override them for one signal (`TRACES`, `LOGS`, or `PROFILES`).
- `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG` work as in Laravel. Spans the sampler drops are still recorded, not exported, so their log lines and failures still arrive.
- `OTEL_PROFILES_EXPORTER=none` turns profiling off, and `OTEL_LOGS_EXPORTER=none` turns off logs and errors.
- `service.name` defaults to `APP_NAME`. Set `OTEL_SERVICE_NAME` when `APP_NAME` is not a stable service identity, such as the starter's `Laravel`.
- `LOG_LEVEL`, including per-package overrides such as `info,app/orders=debug`, also sets which lines are exported.
- `laraveltest` sets `OTEL_SDK_DISABLED=true`, so tests export nothing. Keep it.

## Custom Spans And Logs

- Add spans with `tracing.Start(ctx, "PopularPosts", "user.id", user.ID)` and `defer span.End()`. Laravel's tracer exports them.
- Log with `slog.InfoContext(ctx, ...)` and friends, passing the request or job context, with an operation-oriented message such as `order.charge.failed`. Lines logged with a request's or job's context carry its trace and `request_id`. Add context fields with `log.With`; `log.WithHidden` values stay out of every log. The package exports the application's lines as written, so redact them per [Sensitive data](sensitive-data.md). Laravel's lines are exported as Laravel's span events describe them, with only safe fields and errors as their summaries, when their span ends. Lines that quote mail or SMS content, Laravel's warnings and errors outside any span, dependencies' lines below `WARN`, and the OpenTelemetry SDK's lines stay local by design: do not add a handler to export them.
- Return errors from handlers and jobs, or report them with `r.Report(err)` or `laravel.Report(ctx, err)`. The package turns Laravel's report into the exception record, so do not log the same error again. A framework error (database, Redis, HTTP client, JSON) is exported as Laravel's summary, not its text, even when wrapped with `fmt.Errorf("...: %w", err)`. To keep safe detail, log it yourself at the failure site.
- Profiles link CPU samples to the sampled span that was running. To group samples further, set goroutine labels with `pprof.Do`, keeping values low cardinality and free of user data.
- Start background work with `r.Background` or `laravel.Background`, not a bare `go` statement. Laravel recovers its panics and reports them, and the work stays in the request's trace. A panic in a goroutine started with `go` crashes the process, and no handler can record it.

## Validation

Exercise a route that queries the database, a route that fails, and a queued job (`laravel dev` runs a worker). Then check, with the [Validation](validation.md) queries:

- `traces`: a `Server` span named `GET /route/{param}` with database child spans, and a `Consumer` span for the job in the same trace.
- `logs`: application lines with a `TraceId`, and one record per failure with `exception.type` and `error.fingerprint`. A panic arrives as `FATAL` with type `*web.PanicError`.
- `profiles`: `cpu` and `inuse_space` rows for the service. After a CPU-heavy request, some `cpu` rows carry its `SpanId`.

Stop the server with Ctrl+C before querying a short run, so the last spans, log lines, and profile interval are flushed.
