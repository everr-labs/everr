# Laravel Rust Instrumentation

Use this rule when `Cargo.toml` depends on `laravel-rust`. It replaces the setup module in `rust.md`: Laravel installs the global `tracing` subscriber and its own tracer provider, so a second subscriber or provider fails or exports twice.

## What Laravel Covers

With the `opentelemetry` feature and an endpoint, Laravel exports spans for requests, database queries and transactions, cache and Redis operations, outgoing HTTP, queued jobs, workflows, scheduled tasks, mail, and console commands. They follow the semantic conventions (`http.route`, `db.query.text`, `messaging.system`, ...). Trace context flows through W3C `traceparent`, from a request into the jobs it dispatches, and into `exec` children.

Laravel keeps log lines local and records failures only on spans. `everr-laravel-rust` adds both, so do not hand-write a log exporter or an error reporter.

## Setup

1. Enable the feature, which the starter app leaves off, and add the crate:

   ```toml
   laravel-rust = { version = "0.4", features = ["database-postgres", "opentelemetry"] }
   ```

   ```bash
   cargo add everr-laravel-rust
   ```

2. Export logs and errors, in `src/app.rs`. Inside an existing `with_logging` callback, call `everr_laravel_rust::logs(logging, config)` instead.

   ```rust
   Application::configure()
       .with_logging(everr_laravel_rust::logs)
   ```

3. Flush buffered logs on exit, and record panics Laravel doesn't catch (such as in a `tokio::spawn` task), in `src/main.rs`. Keep the call in `main`: it must install its panic hook before Laravel installs its own.

   ```rust
   fn main() -> ExitCode {
       everr_laravel_rust::run(app::configure())
   }
   ```

4. Keep line tables in release builds, so each error's `exception.stacktrace` names the application's files and lines. `run` already has Laravel record the stack of server errors and panics; do not call `Errors::capture_backtraces` yourself.

   ```toml
   [profile.release]
   debug = "line-tables-only"
   ```

## Browser Route Templates

When the app has a browser half instrumented with `@everr/otel-web` (see [Browser](browser.md)), wire both route sources. Laravel's routes live in Rust, so the browser can't derive templates itself.

- **Requests:** append `everr_laravel_rust::route_header` to the `web` and `api` middleware groups in `src/app.rs`. Every response then carries `x-everr-route` with the matched template, such as `/api/orders/{id}`, which `network()` uses for the span name and `url.template`. Register no `request` resolver. For cross-origin API calls, add `x-everr-route` to `Access-Control-Expose-Headers`.
- **Pages (Inertia):** share the route in `HandleInertiaRequests::share`, then register a `page` resolver that reads it from Inertia's page objects.

```rust
// src/http/middleware/handle_inertia_requests.rs, inside props! { ... }
everrRoute => request.current_route().map(|route| route.uri().to_owned()),
```

```ts
// resources/js/telemetry.ts, imported first in resources/js/app.tsx
import { setRouteResolver } from "@everr/otel-web";

type InertiaPage = { url: string; props?: { everrRoute?: unknown } };
const patterns = new Map<string, string>();

function remember(page: InertiaPage | null | undefined): void {
  const route = page?.props?.everrRoute;
  if (page && typeof route === "string") {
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

Laravel reads these from `.env`. Keep them out of `src/config` and out of committed files.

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

- Use the base endpoint. Laravel appends `/v1/traces` and the crate `/v1/logs`. A custom `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` that doesn't end in `/v1/traces` turns log export off.
- `service.name` defaults to `APP_NAME`. Set `OTEL_SERVICE_NAME` when `APP_NAME` is not a stable service identity, such as the starter's `Laravel`.
- `LOG_LEVEL` (or `RUST_LOG`) also sets which lines are exported.
- The test helper in `src/testing.rs` sets `OTEL_SDK_DISABLED=true`. Keep it, so tests export nothing.

## Custom Spans And Logs

- Add spans with `#[tracing::instrument(skip_all, fields(order.id = %order.id))]` or `tracing::info_span!(...)`. Laravel's layer exports them.
- Log with `tracing::info!` and friends, using an operation-oriented message such as `order.charge.failed`. Lines inside a request or job carry its trace. The crate exports the application's lines as written, so redact them per [Sensitive data](sensitive-data.md). Laravel's lines that quote mail or SMS content and dependencies' lines below `WARN` stay local by design: do not add a layer to export them.
- Return errors with `?` or report them with `laravel::report(error)`. The crate turns Laravel's report into the exception record, so do not log the same error again. A framework error (database, Redis, HTTP client, JSON) is exported as Laravel's summary, not its text, even when wrapped with `.context(...)`. To keep safe detail, log it yourself with `tracing` at the failure site.
- Spawn with `laravel::task::spawn`, not `tokio::spawn`, so the work stays in the request's trace.

## Validation

Exercise a route that queries the database, a route that fails, and a queued job (`laravel dev` runs a worker). Then check, with the [Validation](validation.md) queries:

- `traces`: a `Server` span named `GET /route/{param}` with database child spans, and a `Consumer` span for the job in the same trace.
- `logs`: application lines with a `TraceId`, and one record per failure with `exception.type`, `error.fingerprint`, and an `exception.stacktrace` that starts at the application's frame where the failure happened.

Stop the server with Ctrl+C before querying a short run, so `run` flushes the last log lines.
