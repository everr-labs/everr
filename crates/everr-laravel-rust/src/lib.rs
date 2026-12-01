//! Export [Laravel for Rust](https://laravel.com/rust) logs and errors over OpenTelemetry.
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

use std::cell::Cell;
use std::process::ExitCode;
use std::sync::{Once, OnceLock};

use laravel::config::Config;
use laravel::foundation::{ApplicationBuilder, LogLayers};
use opentelemetry::InstrumentationScope;
use opentelemetry::logs::{AnyValue, LogRecord as _, Severity};
use opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge;
use opentelemetry_otlp::{WithExportConfig as _, WithHttpConfig as _};
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::error::OTelSdkResult;
use opentelemetry_sdk::logs::{LogProcessor, SdkLogRecord, SdkLoggerProvider};
use tracing_subscriber::Layer;
use tracing_subscriber::filter::{FilterExt as _, filter_fn};

static PROVIDER: OnceLock<SdkLoggerProvider> = OnceLock::new();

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
        .with_headers(otel.headers.clone().into_iter().collect())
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

/// Runs the application, then exports the log lines still buffered. Use it in place of
/// `ApplicationBuilder::run` in `main`, since Laravel has no shutdown hook for log exporters.
///
/// It also records the panics Laravel doesn't catch, such as one in a task spawned with
/// `tokio::spawn` or on a thread the application starts.
pub fn run(app: ApplicationBuilder) -> ExitCode {
    report_unhandled_panics();
    let code = app.run();
    if let Some(provider) = PROVIDER.get() {
        let _ = provider.shutdown();
    }
    code
}

/// Logs each panic as a fatal error, then lets the previous hook print it.
///
/// Laravel installs its own hook when the application is created, and calls the hook it replaced
/// only for panics it doesn't catch and report itself. Installing this one first, from [`run`],
/// therefore records exactly the panics that would otherwise only be printed.
fn report_unhandled_panics() {
    static INSTALLED: Once = Once::new();
    thread_local! {
        static PANICKING: Cell<bool> = const { Cell::new(false) };
    }

    INSTALLED.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            // A panic while exporting this one would re-enter the hook.
            if !PANICKING.replace(true) {
                let location = info
                    .location()
                    .map(|at| format!("{}:{}:{}", at.file(), at.line(), at.column()));
                let message = info.payload_as_str().unwrap_or("Box<dyn Any>");
                match &location {
                    Some(at) => tracing::error!(target: PANIC_TARGET, location = %at, "panic at {at}: {message}"),
                    None => tracing::error!(target: PANIC_TARGET, "panic: {message}"),
                }
                // The panic may end the process before `run` flushes.
                if let Some(provider) = PROVIDER.get() {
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
    OpenTelemetryTracingBridge::new(provider)
        .with_filter(config.logging.level.filter().and(filter_fn(exported)))
}

/// The fields of Laravel's lines that quote a message's content, such as the `log` mailer's
/// recipients and subject, which Laravel's own exporter also keeps local.
const CONTENT_FIELDS: [&str; 7] = ["to", "from", "cc", "bcc", "subject", "html", "text"];

/// Which lines that pass `LOG_LEVEL` leave the process.
///
/// Laravel's lines are exported even though Laravel puts them on spans too: a span event is lost
/// with an unsampled trace, and a line outside any span isn't exported at all.
fn exported(metadata: &tracing::Metadata<'_>) -> bool {
    let target = metadata.target();
    // The SDK logs its own failures with `tracing`.
    if target.starts_with("opentelemetry") {
        return false;
    }
    // SQLx's statement lines quote SQL with its literals.
    if target == "sqlx::query" {
        return false;
    }
    if target == "laravel" || target.starts_with("laravel::") {
        return !metadata
            .fields()
            .iter()
            .any(|field| CONTENT_FIELDS.contains(&field.name()));
    }
    // A dependency's warnings and errors carry the operational signal, such as a pool timeout or
    // a reset connection. Its lower levels can quote payloads, and nobody chose to log them.
    if target == "log" || is_dependency(metadata) {
        return *metadata.level() <= tracing::Level::WARN;
    }
    true
}

/// Cargo builds registry and git dependencies from its own source directories, which `file!()`
/// names by absolute path.
fn is_dependency(metadata: &tracing::Metadata<'_>) -> bool {
    metadata.file().is_some_and(|file| {
        let file = file.replace('\\', "/");
        file.contains("/registry/src/")
            || file.contains("/git/checkouts/")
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
        if target != Some("laravel::errors") && target != Some(PANIC_TARGET) {
            return;
        }
        let unhandled = target == Some(PANIC_TARGET);

        let field = |key: &str| {
            record
                .attributes_iter()
                .find(|(name, _)| name.as_str() == key)
                .map(|(_, value)| text(value))
        };
        let kind = match field("type") {
            Some(kind) => kind,
            None if unhandled => "panic".to_owned(),
            None => "Error".to_owned(),
        };
        let location = field("location");
        let causes = field("causes");
        let message = record.body().map(text).unwrap_or_default();

        if unhandled || kind.ends_with("::Panic") {
            record.set_severity_number(Severity::Fatal);
            record.set_severity_text("FATAL");
        }
        // Messages often carry ids, so errors group by where they were created instead.
        if let Some(location) = &location {
            record.add_attribute("error.fingerprint", format!("{kind}@{location}"));
        }
        // Rust errors carry no stack, so the trace is where Laravel saw the error and its causes.
        let stack = location
            .map(|location| format!("at {location}"))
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
