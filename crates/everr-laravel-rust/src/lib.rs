//! Export [Laravel Rust](https://laravel.com/rust) logs and errors over OpenTelemetry.
//!
//! Laravel exports traces when the `OTEL_*` variables set an endpoint, but it keeps its log
//! lines local. This crate sends them to the same endpoint, with the same headers and resource,
//! and turns every failure Laravel reports (a request, job, or command error, or a panic) into
//! an exception log record. With [`run`], panics Laravel doesn't catch, such as one in a task
//! spawned with `tokio::spawn`, are recorded too.
//!
//! ```no_run
//! # mod app { pub fn configure() -> laravel::foundation::ApplicationBuilder { laravel::Application::configure() } }
//! // src/app.rs
//! # fn configure() -> laravel::foundation::ApplicationBuilder {
//! laravel::Application::configure().with_logging(everr_laravel_rust::logs)
//! # }
//!
//! // src/main.rs
//! fn main() -> std::process::ExitCode {
//!     everr_laravel_rust::run(app::configure())
//! }
//! ```
//!
//! [`route_header`] sends each response's route template to the browser, so
//! `@everr/otel-web` names a request `GET /users/{user}`, as the server's span does.

use std::cell::{Cell, RefCell};
use std::process::ExitCode;
use std::sync::{Once, OnceLock};
use std::time::SystemTime;

use laravel::axum::http::HeaderValue;
use laravel::config::Config;
use laravel::errors::{Errors, Frame};
use laravel::foundation::{ApplicationBuilder, LogLayers};
use laravel::http::{Next, Request, Response};
// Laravel's own crate, for what `laravel-rust` keeps internal: the summary its exporter sends in
// place of a framework error's text, and the error it builds from a panic. `laravel-rust` pins it
// to its own exact version, so this resolves to the same copy.
use laravel_core::errors::panic::Panic;
use laravel_core::foundation::telemetry;
use opentelemetry::InstrumentationScope;
use opentelemetry::logs::{AnyValue, LogRecord as _, Logger as _, LoggerProvider as _, Severity};
use opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge;
use opentelemetry_otlp::{WithExportConfig as _, WithHttpConfig as _};
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::error::OTelSdkResult;
use opentelemetry_sdk::logs::{LogProcessor, SdkLogRecord, SdkLogger, SdkLoggerProvider};
use opentelemetry_sdk::resource::TelemetryResourceDetector;
use tracing_subscriber::Layer;
use tracing_subscriber::filter::{EnvFilter, FilterExt as _, Targets, filter_fn};

static PROVIDER: OnceLock<SdkLoggerProvider> = OnceLock::new();
static PANIC_HOOK: Once = Once::new();

/// The target of the line this crate logs for a panic that Laravel doesn't report.
const PANIC_TARGET: &str = "everr_laravel_rust::panic";

/// Exports the application's log lines over OTLP. Pass it to
/// [`with_logging`](ApplicationBuilder::with_logging), or call it from your own `with_logging`
/// callback next to other layers.
///
/// Logs go to the traces endpoint's sibling `/v1/logs` path, so set `OTEL_EXPORTER_OTLP_ENDPOINT`.
/// Without an endpoint, or with a custom `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` that doesn't end in
/// `/v1/traces`, this does nothing.
pub fn logs(logging: &mut LogLayers, config: &Config) {
    let otel = &config.opentelemetry;
    let Some(endpoint) = otel
        .endpoint
        .as_deref()
        .and_then(|traces| traces.strip_suffix("/v1/traces"))
        .map(|base| format!("{base}/v1/logs"))
    else {
        return;
    };
    let exporter = match opentelemetry_otlp::LogExporter::builder()
        .with_http()
        .with_endpoint(endpoint)
        // The config holds decoded values, and `with_headers` decodes them again, as Laravel's
        // own exporter accounts for.
        .with_headers(
            otel.headers
                .iter()
                .map(|(name, value)| (name.clone(), value.replace('%', "%25")))
                .collect(),
        )
        .build()
    {
        Ok(exporter) => exporter,
        Err(error) => {
            eprintln!("everr-laravel-rust: log export is off: {error}");
            return;
        }
    };
    let provider = SdkLoggerProvider::builder()
        .with_log_processor(LaravelErrors)
        .with_batch_exporter(exporter)
        .with_resource(resource(config))
        .build();

    logging.layer(bridge(&provider, config));
    let _ = PROVIDER.set(provider);
}

/// Middleware that sends the matched route's template, such as `/users/{user}`, in an
/// `x-everr-route` response header. `@everr/otel-web` names the browser's span for the request
/// after it, and records it as `url.template`, so the browser and the server agree on the route.
///
/// Add it to the `web` and `api` groups, which run once the route has matched:
///
/// ```no_run
/// laravel::Application::configure().with_middleware(|middleware, _| {
///     middleware.web(|web| {
///         web.append(everr_laravel_rust::route_header);
///     });
///     middleware.api(|api| {
///         api.append(everr_laravel_rust::route_header);
///     });
/// });
/// ```
///
/// For requests from another origin, also list `x-everr-route` in the CORS
/// `Access-Control-Expose-Headers`, or the browser won't let the page read it.
#[laravel::http::middleware]
pub async fn route_header(request: Request, next: Next) -> Response {
    let route = request
        .current_route()
        .and_then(|route| HeaderValue::from_str(route.uri()).ok());
    let mut response = next.run(request).await;
    if let Some(route) = route {
        response.headers_mut().insert("x-everr-route", route);
    }
    response
}

/// Runs the application, then exports the log lines still buffered. Use it in place of
/// `ApplicationBuilder::run` in `main`, since Laravel has no shutdown hook for log exporters.
///
/// It also records the panics Laravel doesn't catch, such as one in a task spawned with
/// `tokio::spawn` or on a thread the application starts, and has Laravel record the stack of every
/// server error and panic, which needs line tables in release builds:
///
/// ```toml
/// [profile.release]
/// debug = "line-tables-only"
/// ```
pub fn run(app: ApplicationBuilder) -> ExitCode {
    report_unhandled_panics();
    let code = app.with_errors(report_errors).run();
    if let Some(provider) = PROVIDER.get() {
        let _ = provider.shutdown();
    }
    code
}

thread_local! {
    /// The text of the error this thread's reporter exported last, until Laravel logs its line.
    static REPORTED: RefCell<Option<String>> = const { RefCell::new(None) };
    /// The stack of the exception record being emitted on this thread.
    static STACK: RefCell<Option<Vec<String>>> = const { RefCell::new(None) };
}

/// Exports every server error and panic from a reporter, with the stack Laravel records for it,
/// which it otherwise does only with `APP_DEBUG`. Client errors (`4xx`) never reach reporters.
///
/// Laravel logs a reported error after its reporters run, but not once Laravel Cloud's error
/// monitoring has taken it, so the record can't wait for that line.
fn report_errors(errors: &mut Errors, _: &Config) {
    errors.capture_backtraces(true);
    errors.report_all(|error| {
        tracing::dispatcher::get_default(|dispatch| {
            if let Some(lines) = dispatch.downcast_ref::<FrameworkLines>() {
                lines.report(error);
            }
        });
    });
}

/// Where Laravel's line for `error` says it was created: its caller, or where it panicked.
fn error_location(error: &laravel::Error) -> Option<String> {
    error
        .location()
        .map(laravel_core::error::display_location)
        .or_else(|| {
            error
                .downcast_ref::<Panic>()?
                .location()
                .map(ToString::to_string)
        })
}

/// The error's stack, one line per frame, from where it was created down through the
/// application's own frames. The frames between them that aren't the application's, such as
/// Laravel's middleware and the async runtime, are counted instead of listed.
///
/// Without line tables, as in a release build by default, no frame is known to be the
/// application's, so this is empty and the record keeps the error's location only.
fn stack(error: &laravel::Error) -> Vec<String> {
    let frames = error.frames();
    if !frames.iter().any(|frame| frame.in_app) {
        return Vec::new();
    }
    let root = build_root(error, &frames);

    let mut lines = Vec::new();
    let mut hidden = 0;
    let mut reached_app = false;
    for frame in &frames {
        if reached_app && !frame.in_app {
            hidden += 1;
            continue;
        }
        if hidden > 0 {
            lines.push(format!("... {hidden} frames outside the application"));
            hidden = 0;
        }
        reached_app |= frame.in_app;
        lines.push(format_frame(frame, root));
    }
    if hidden > 0 {
        lines.push(format!("... {hidden} frames outside the application"));
    }
    lines
}

/// The directory the application was built in, which the debug info puts in front of each of its
/// files. Laravel's location for the error leaves it out, so it's what a frame's file has in front
/// of that location.
fn build_root<'a>(error: &laravel::Error, frames: &'a [Frame]) -> Option<&'a str> {
    let location = error
        .location()
        .map(|location| location.file())
        .or_else(|| {
            error
                .downcast_ref::<Panic>()
                .and_then(Panic::location)
                .map(|location| location.file.as_str())
        })?;
    frames
        .iter()
        .filter(|frame| frame.in_app)
        .find_map(|frame| frame.file.as_deref()?.strip_suffix(location))
        .filter(|root| !root.is_empty())
}

/// A frame as `at function (file:line:column)`, with an application file relative to the build
/// directory, whose path can name the machine's user. Without the build directory, as for an error
/// Laravel created, an application file starts at its `src` directory.
fn format_frame(frame: &Frame, root: Option<&str>) -> String {
    let function = frame.function.as_deref().unwrap_or("<unknown>");
    let Some(file) = frame.file.as_deref() else {
        return format!("at {function}");
    };
    let relative = root.and_then(|root| file.strip_prefix(root)).or_else(|| {
        frame
            .in_app
            .then(|| file.rfind("/src/").or_else(|| file.rfind("\\src\\")))
            .flatten()
            .map(|at| &file[at + 1..])
    });
    let mut place = relative.unwrap_or(file).to_owned();
    for number in [frame.line, frame.column]
        .into_iter()
        .map_while(|number| number)
    {
        place = format!("{place}:{number}");
    }
    format!("at {function} ({place})")
}

/// Logs each panic as a fatal error, then lets the previous hook print it.
///
/// Laravel installs its own hook when the application is created, and calls the hook it replaced
/// only for panics it doesn't catch and report itself. Installing this one first, from [`run`],
/// therefore records exactly the panics that would otherwise only be printed.
fn report_unhandled_panics() {
    thread_local! {
        static PANICKING: Cell<bool> = const { Cell::new(false) };
    }

    PANIC_HOOK.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            // A panic while exporting this one would re-enter the hook.
            if !PANICKING.replace(true) {
                // Laravel's own error for a panic, so a panic site gets the same type and
                // location whether or not Laravel catches it.
                let error = laravel_core::errors::panic::into_error(info.payload());
                let location = error
                    .downcast_ref::<Panic>()
                    .and_then(Panic::location)
                    .map(ToString::to_string);
                tracing::error!(
                    target: PANIC_TARGET,
                    r#type = error.type_name(),
                    location = location.map(tracing::field::display),
                    "{error}"
                );
                // Waiting for the export blocks the thread, so do it only when the panic ends
                // the process: on the main thread, or with `panic = "abort"`.
                let fatal = cfg!(panic = "abort") || std::thread::current().name() == Some("main");
                if fatal && let Some(provider) = PROVIDER.get() {
                    let _ = provider.force_flush();
                }
                PANICKING.set(false);
            }
            previous(info);
        }));
    });
}

/// The same resource Laravel gives its spans, so logs and traces land on the same service.
fn resource(config: &Config) -> Resource {
    let otel = &config.opentelemetry;
    let service_name = otel
        .service_name
        .clone()
        .or_else(|| {
            otel.resource_attributes
                .get("service.name")
                .filter(|name| !name.is_empty())
                .cloned()
        })
        .unwrap_or_else(|| config.app.name.clone());

    Resource::builder_empty()
        .with_detector(Box::new(TelemetryResourceDetector))
        .with_attributes(
            otel.resource_attributes
                .iter()
                .map(|(key, value)| opentelemetry::KeyValue::new(key.clone(), value.clone())),
        )
        .with_service_name(service_name)
        .build()
}

fn bridge(
    provider: &SdkLoggerProvider,
    config: &Config,
) -> impl Layer<tracing_subscriber::Registry> + Send + Sync + 'static {
    // The cheap target checks go first, so each layer drops the other's lines before `LOG_LEVEL`.
    let framework = FrameworkLines {
        logger: provider.logger("laravel"),
        reports_errors: config
            .logging
            .level
            .as_str()
            .parse::<Targets>()
            .map_or(true, |level| {
                level.would_enable("laravel::errors", &tracing::Level::ERROR)
            }),
    };
    OpenTelemetryTracingBridge::new(provider)
        .with_filter(filter_fn(exported).and(EnvFilter::new(config.logging.level.as_str())))
        .and_then(
            framework.with_filter(
                filter_fn(|metadata| is_framework(metadata.target()) && !quotes_content(metadata))
                    .and(EnvFilter::new(config.logging.level.as_str())),
            ),
        )
}

fn is_framework(target: &str) -> bool {
    target == "laravel" || target.starts_with("laravel::")
}

/// The fields of Laravel's lines that quote a message's content, such as recipients and subject.
const CONTENT_FIELDS: [&str; 7] = ["to", "from", "cc", "bcc", "subject", "html", "text"];

/// The only fields of Laravel's lines that leave the process, the same list Laravel's own
/// exporter uses for span events (`EXPORTED_FIELDS` in `foundation/opentelemetry.rs`).
const EXPORTED_FIELDS: [&str; 34] = [
    "action",
    "asset",
    "attachments",
    "attempt",
    "batch",
    "callback",
    "channel",
    "channels",
    "dialect",
    "duration_ms",
    "error",
    "event",
    "exit_code",
    "id",
    "job",
    "key",
    "location",
    "mailable",
    "mailer",
    "method",
    "path",
    "program",
    "queue",
    "reason",
    "route",
    "sender",
    "socket",
    "socket_id",
    "spans",
    "sql",
    "stack",
    "status",
    "step",
    "store",
];

/// The `summary.error_type` Laravel gives an application's own error, whose text the
/// application wrote. Any other type names the framework error in the chain.
const APPLICATION_ERROR: &str = "_OTHER";

/// Exports Laravel's own lines the way Laravel exports them as span events: only the
/// [`EXPORTED_FIELDS`], and for a line about a failure, the failure's summary in place of its text,
/// since a framework error's text can quote bound values, URLs, or response bodies. An
/// application's own error keeps its text and causes.
struct FrameworkLines {
    logger: SdkLogger,
    /// Whether `LOG_LEVEL` lets Laravel's error lines through, which a reported error follows too.
    /// A filter with span or field directives counts as letting them through.
    reports_errors: bool,
}

impl FrameworkLines {
    /// Exports a reported error as the line Laravel logs for it, which it then leaves out.
    fn report(&self, error: &laravel::Error) {
        if !self.reports_errors {
            return;
        }
        telemetry::logging(error, || {
            let logged = telemetry::logged();
            let mut fields = FrameworkFields::new(logged.as_ref(), 3);
            fields.message = error.to_string();
            fields.attributes.push(("type", error.type_name().into()));
            if let Some(location) = error_location(error) {
                fields.attributes.push(("location", location.into()));
            }
            let causes: Vec<String> = error.chain().skip(1).map(ToString::to_string).collect();
            if fields.export_causes && !causes.is_empty() {
                let causes = serde_json::to_string(&causes).unwrap_or_default();
                fields.attributes.push(("causes", causes.into()));
            }
            REPORTED.set(Some(fields.message.clone()));
            if is_awaited_panic(&fields) {
                return;
            }
            STACK.set(Some(stack(error)));
            self.emit(
                "laravel::errors",
                &tracing::Level::ERROR,
                fields,
                logged.as_ref(),
            );
        });
    }

    fn emit(
        &self,
        target: &str,
        level: &tracing::Level,
        fields: FrameworkFields<'_>,
        logged: Option<&telemetry::Logged>,
    ) {
        let mut message = fields.message;
        if let Some(logged) = logged {
            for text in logged.texts.iter().filter(|text| !text.is_empty()) {
                message = message.replace(text.as_str(), &logged.summary.description);
            }
        }
        let mut record = self.logger.create_log_record();
        record.set_target(target.to_owned());
        record.set_timestamp(SystemTime::now());
        record.set_severity_number(severity(level));
        record.set_severity_text(level.as_str());
        record.set_body(message.into());
        record.add_attributes(fields.attributes);
        if let Some(logged) = logged.filter(|logged| logged.summary.error_type != APPLICATION_ERROR)
        {
            record.add_attribute("error.type", logged.summary.error_type.clone());
        }
        self.logger.emit(record);
    }
}

impl<S: tracing::Subscriber> Layer<S> for FrameworkLines {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        let metadata = event.metadata();
        let logged = telemetry::logged();
        let mut fields = FrameworkFields::new(logged.as_ref(), metadata.fields().len());
        event.record(&mut fields);
        // The line of an error the reporter exported already. Any other error line, such as a
        // reporter's panic, keeps the reporter's error waiting for its own line.
        if metadata.target() == "laravel::errors"
            && REPORTED.with_borrow_mut(|reported| {
                let exported = reported.as_ref() == Some(&fields.message);
                if exported {
                    *reported = None;
                }
                exported
            })
        {
            return;
        }
        if is_awaited_panic(&fields) {
            return;
        }
        self.emit(metadata.target(), metadata.level(), fields, logged.as_ref());
    }
}

/// A task's panic that comes back through its `JoinHandle` as a `JoinError`, which the
/// application awaited with `?`. The panic hook recorded the panic already, with its location.
fn is_awaited_panic(fields: &FrameworkFields<'_>) -> bool {
    let attribute = |key: &str| {
        fields
            .attributes
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| text(value))
    };
    PANIC_HOOK.is_completed()
        && attribute("type").is_some_and(|kind| kind.ends_with("JoinError"))
        && (fields.message.contains(" panicked")
            || attribute("causes").is_some_and(|causes| causes.contains(" panicked")))
}

struct FrameworkFields<'a> {
    message: String,
    attributes: Vec<(&'static str, AnyValue)>,
    /// Laravel's summary of the failure being logged, if any.
    summary: Option<&'a str>,
    export_causes: bool,
}

impl<'a> FrameworkFields<'a> {
    fn new(logged: Option<&'a telemetry::Logged>, fields: usize) -> Self {
        Self {
            message: String::new(),
            attributes: Vec::with_capacity(fields),
            summary: logged.map(|logged| logged.summary.description.as_str()),
            // Causes quote a framework error's text, unless the whole chain is the application's.
            export_causes: logged
                .is_none_or(|logged| logged.summary.error_type == APPLICATION_ERROR),
        }
    }

    fn exports(&self, field: &tracing::field::Field) -> bool {
        match field.name() {
            // The error's type name, which holds no data, for `exception.type`.
            "type" => true,
            "causes" => self.export_causes,
            name => EXPORTED_FIELDS.contains(&name),
        }
    }

    fn push(&mut self, field: &tracing::field::Field, value: impl Into<AnyValue>) {
        if self.exports(field) {
            self.attributes.push((field.name(), value.into()));
        }
    }
}

impl tracing::field::Visit for FrameworkFields<'_> {
    fn record_i64(&mut self, field: &tracing::field::Field, value: i64) {
        self.push(field, value);
    }

    fn record_u64(&mut self, field: &tracing::field::Field, value: u64) {
        self.push(field, i64::try_from(value).unwrap_or(i64::MAX));
    }

    fn record_f64(&mut self, field: &tracing::field::Field, value: f64) {
        self.push(field, value);
    }

    fn record_bool(&mut self, field: &tracing::field::Field, value: bool) {
        self.push(field, value);
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        self.record_debug(field, &format_args!("{value}"));
    }

    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        match field.name() {
            "message" => self.message = format!("{value:?}"),
            // Only an error's summary leaves the process, as in Laravel's own exporter.
            "error" => {
                if let Some(summary) = self.summary {
                    self.push(field, summary.to_owned());
                }
            }
            _ if self.exports(field) => self.push(field, format!("{value:?}")),
            _ => {}
        }
    }
}

fn severity(level: &tracing::Level) -> Severity {
    match *level {
        tracing::Level::TRACE => Severity::Trace,
        tracing::Level::DEBUG => Severity::Debug,
        tracing::Level::INFO => Severity::Info,
        tracing::Level::WARN => Severity::Warn,
        tracing::Level::ERROR => Severity::Error,
    }
}

/// Which lines that pass `LOG_LEVEL` leave the process.
///
/// Laravel's lines are exported even though Laravel puts them on spans too: a span event is lost
/// with an unsampled trace, and a line outside any span isn't exported at all.
fn exported(metadata: &tracing::Metadata<'_>) -> bool {
    let target = metadata.target();
    // Laravel's lines go through `FrameworkLines`, and the SDK logs its own failures with `tracing`.
    if is_framework(target) || target.starts_with("opentelemetry") {
        return false;
    }
    // A dependency's warnings and errors carry the operational signal, such as a pool timeout or
    // a reset connection. Its lower levels can quote payloads, and nobody chose to log them.
    *metadata.level() <= tracing::Level::WARN || !(target == "log" || is_dependency(metadata))
}

/// Laravel's lines that quote a message's content, such as the `log` mailer's preview of an
/// email, which Laravel's own exporter also keeps local.
fn quotes_content(metadata: &tracing::Metadata<'_>) -> bool {
    metadata
        .fields()
        .iter()
        .any(|field| CONTENT_FIELDS.contains(&field.name()))
}

/// Cargo builds registry and git dependencies from its own source directories, which `file!()`
/// names by absolute path.
fn is_dependency(metadata: &tracing::Metadata<'_>) -> bool {
    metadata.file().is_some_and(|file| {
        [
            "/registry/src/",
            "/git/checkouts/",
            "\\registry\\src\\",
            "\\git\\checkouts\\",
        ]
        .iter()
        .any(|dir| file.contains(dir))
            || file.starts_with("/rustc/")
    })
}

/// Turns the line Laravel logs for every reported failure, and the line this crate logs for a
/// panic Laravel doesn't catch, into an exception record, so each failure is recorded once.
#[derive(Debug)]
struct LaravelErrors;

impl LogProcessor for LaravelErrors {
    fn emit(&self, record: &mut SdkLogRecord, _: &InstrumentationScope) {
        // The `tracing` bridge names every event `event <file>:<line>`, an absolute build path.
        if record
            .event_name()
            .is_some_and(|name| name.starts_with("event "))
        {
            record.set_event_name("");
        }
        let target = record.target().map(AsRef::as_ref);
        let reported = target == Some("laravel::errors");
        if !reported && target != Some(PANIC_TARGET) {
            return;
        }

        let field = |key: &str| {
            record
                .attributes_iter()
                .find(|(name, _)| name.as_str() == key)
                .map(|(_, value)| text(value))
        };
        let kind = field("type").unwrap_or_else(|| "Error".to_owned());
        let location = field("location");
        let causes = field("causes");
        let message = record.body().map(text).unwrap_or_default();

        if kind == std::any::type_name::<Panic>() {
            record.set_severity_number(Severity::Fatal);
            record.set_severity_text("FATAL");
        }
        // Messages often carry ids, so errors group by where they were created instead.
        if let Some(location) = &location {
            record.add_attribute("error.fingerprint", format!("{kind}@{location}"));
        }
        // The stack Laravel recorded, or, without one, where Laravel saw the error. Then its causes.
        let recorded = reported
            .then(|| STACK.take())
            .flatten()
            .filter(|stack| !stack.is_empty());
        let stack = recorded
            .unwrap_or_else(|| {
                location
                    .map(|location| format!("at {location}"))
                    .into_iter()
                    .collect()
            })
            .into_iter()
            .chain(causes.iter().flat_map(|causes| caused_by(causes)))
            .collect::<Vec<_>>()
            .join("\n");
        if !stack.is_empty() {
            record.add_attribute("exception.stacktrace", stack);
        }
        record.add_attribute("exception.type", kind);
        record.add_attribute("exception.message", message);
    }

    fn force_flush(&self) -> OTelSdkResult {
        Ok(())
    }

    fn shutdown_with_timeout(&self, _: std::time::Duration) -> OTelSdkResult {
        Ok(())
    }
}

/// Laravel writes an error's causes as a JSON list of messages.
fn caused_by(causes: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(causes)
        .unwrap_or_else(|_| vec![causes.to_owned()])
        .into_iter()
        .map(|cause| format!("Caused by: {cause}"))
        .collect()
}

fn text(value: &AnyValue) -> String {
    match value {
        AnyValue::String(value) => value.to_string(),
        other => format!("{other:?}"),
    }
}

#[cfg(test)]
mod tests;
