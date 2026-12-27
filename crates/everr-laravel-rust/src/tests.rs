use laravel::Application;
use laravel::testing::prelude::*;
use opentelemetry::logs::Severity;
use opentelemetry_sdk::logs::in_memory_exporter::LogDataWithResource;
use opentelemetry_sdk::logs::{InMemoryLogExporter, SdkLoggerProvider};
use tracing_subscriber::layer::SubscriberExt as _;

use super::{LaravelErrors, bridge, report_errors, report_unhandled_panics, route_header};

fn routes(route: &mut Router) {
    route.get("/boom", async || -> laravel::Result<&'static str> {
        Err(laravel::Error::msg("card declined for order 42"))
    });
    route.get("/panic", async || -> &'static str {
        panic!("ledger out of balance")
    });
    route.get("/spawn", async || {
        // A task of its own: Laravel doesn't catch its panic, Tokio only ends the task.
        let _ = tokio::spawn(async { panic!("worker lost its queue") }).await;
        "ok"
    });
    route.get(
        "/awaited-panic",
        async || -> laravel::Result<&'static str> {
            laravel::task::spawn(async { panic!("hash worker died") }).await?;
            Ok("ok")
        },
    );
    route.get("/json", async || -> laravel::Result<&'static str> {
        // A framework error whose text quotes its input: serde_json echoes the value it rejected.
        let _: u32 = serde_json::from_str("\"sk-live-secret-123\"")?;
        Ok("ok")
    });
    route.get(
        "/json-context",
        async || -> laravel::Result<&'static str> {
            let _: u32 = serde_json::from_str("\"sk-live-secret-123\"")
                .context("couldn't read the webhook")?;
            Ok("ok")
        },
    );
    route.get("/framework-fields", async || {
        tracing::warn!(target: "laravel::http::client", url = "https://api.test/v1?api_key=sk-live-secret-123", status = 503, "Request failed");
        "ok"
    });
    route.get("/upstream", async || -> laravel::Result<&'static str> {
        Err(std::io::Error::other("connection reset")).context("payment gateway timeout")?
    });
    route.get("/sms", async || -> laravel::Result<&'static str> {
        laravel::sms::to("+15555550123")
            .send("Your table is ready.")
            .await?;
        Ok("sent")
    });
    route.get("/ok", async || {
        tracing::info!("order.lookup.done");
        "ok"
    });
}

/// Sends `path` to a Laravel app that logs through this crate, and returns the exported records.
async fn export(path: &str) -> Vec<LogDataWithResource> {
    export_with(path, &[]).await
}

async fn export_with(path: &str, env: &[(&str, &str)]) -> Vec<LogDataWithResource> {
    // As `run` does, before Laravel installs its own hook.
    report_unhandled_panics();
    let mut builder = Application::configure()
        .for_testing(env!("CARGO_MANIFEST_DIR"))
        // Laravel logs request lines at `info` only in local development.
        .with_env("APP_ENV", "local");
    for (key, value) in env {
        builder = builder.with_env(*key, *value);
    }
    let app = builder
        .with_routing(|routing, _| {
            routing.api(routes);
        })
        .with_errors(report_errors)
        .create();
    let exporter = InMemoryLogExporter::default();
    let provider = SdkLoggerProvider::builder()
        .with_log_processor(LaravelErrors)
        .with_simple_exporter(exporter.clone())
        .build();
    let _subscriber = tracing::subscriber::set_default(
        tracing_subscriber::registry().with(bridge(&provider, app.config())),
    );

    app.get(format!("/api{path}")).await;
    exporter.get_emitted_logs().unwrap()
}

fn attribute(log: &LogDataWithResource, key: &str) -> Option<String> {
    log.record
        .attributes_iter()
        .find(|(name, _)| name.as_str() == key)
        .map(|(_, value)| super::text(value))
}

fn exceptions(logs: &[LogDataWithResource]) -> Vec<&LogDataWithResource> {
    logs.iter()
        .filter(|log| attribute(log, "exception.type").is_some())
        .collect()
}

fn exported_text(logs: &[LogDataWithResource]) -> String {
    logs.iter()
        .map(|log| format!("{:?}", log.record))
        .collect::<Vec<_>>()
        .join("\n")
}

#[tokio::test]
async fn a_failed_request_is_exported_as_an_exception_grouped_by_where_it_failed() {
    let logs = export("/boom").await;
    let error = exceptions(&logs)[0];

    assert_eq!(error.record.severity_number(), Some(Severity::Error));
    assert_eq!(
        attribute(error, "exception.message").as_deref(),
        Some("card declined for order 42")
    );
    let fingerprint = attribute(error, "error.fingerprint").unwrap();
    assert!(fingerprint.contains("src/tests.rs:"), "{fingerprint}");
    assert!(!fingerprint.contains("42"), "{fingerprint}");
}

#[tokio::test]
async fn a_failed_request_is_exported_when_laravel_cloud_takes_its_log_line() {
    // Laravel Cloud's socket, which takes the report, so Laravel doesn't log the error.
    let cloud = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let socket = format!("tcp://{}", cloud.local_addr().unwrap());
    let logs = export_with(
        "/boom",
        &[
            ("LARAVEL_CLOUD_ERROR_MONITORING", "{}"),
            ("LARAVEL_CLOUD_LOG_SOCKET", &socket),
        ],
    )
    .await;

    let [error] = exceptions(&logs)[..] else {
        panic!("expected one exception record: {}", exported_text(&logs));
    };
    assert_eq!(
        attribute(error, "exception.message").as_deref(),
        Some("card declined for order 42")
    );
}

#[tokio::test]
async fn a_panic_is_exported_once_as_a_fatal_exception_at_the_panic_location() {
    let logs = export("/panic").await;
    let [panic] = exceptions(&logs)[..] else {
        panic!("expected one exception record: {}", exported_text(&logs));
    };

    assert_eq!(panic.record.severity_number(), Some(Severity::Fatal));
    assert!(
        attribute(panic, "error.fingerprint")
            .unwrap()
            .contains("src/tests.rs:")
    );
}

#[tokio::test]
async fn lines_are_exported_without_build_paths_as_event_names() {
    let logs = export("/ok").await;
    assert!(
        logs.iter()
            .any(|log| log.record.body().map(super::text).as_deref() == Some("order.lookup.done"))
    );

    for log in &logs {
        assert_eq!(
            log.record.event_name().unwrap_or_default(),
            "",
            "{:?}",
            log.record
        );
    }
    assert!(exceptions(&logs).is_empty());
}

#[tokio::test]
async fn an_errors_causes_are_exported_in_its_stacktrace() {
    let logs = export("/upstream").await;
    let error = exceptions(&logs)[0];

    let stack = attribute(error, "exception.stacktrace").unwrap();
    assert!(stack.contains("Caused by: connection reset"), "{stack}");
}

#[tokio::test]
async fn a_failed_request_exports_its_stack_from_where_it_failed() {
    let logs = export("/boom").await;
    let error = exceptions(&logs)[0];

    let stack = attribute(error, "exception.stacktrace").unwrap();
    // The handler's frame comes first, where `/boom` returned its error.
    assert!(
        stack.lines().next().unwrap().contains("(src/tests.rs:"),
        "{stack}"
    );
    // Laravel's and the runtime's frames in between are counted, not listed.
    assert!(stack.contains("frames outside the application"), "{stack}");
    // Files are relative to the build directory, whose path can name the machine's user.
    assert!(!stack.contains(env!("CARGO_MANIFEST_DIR")), "{stack}");
}

#[tokio::test]
async fn laravel_lines_are_exported_unless_they_quote_message_content() {
    let logs = export("/sms").await;
    let exported = exported_text(&logs);

    assert!(exported.contains("GET /api/sms 200"), "{exported}");
    assert!(!exported.contains("+15555550123"), "{exported}");
}

#[tokio::test]
async fn a_panic_laravel_does_not_catch_is_exported_as_a_fatal_exception() {
    let logs = export("/spawn").await;
    let panic = exceptions(&logs)[0];

    assert_eq!(panic.record.severity_number(), Some(Severity::Fatal));
    assert_eq!(
        attribute(panic, "exception.message").as_deref(),
        panic.record.body().map(super::text).as_deref()
    );
    // The same type and shortened location Laravel gives a panic it catches.
    let kind = attribute(panic, "exception.type").unwrap();
    assert!(kind.ends_with("::Panic"), "{kind}");
    let fingerprint = attribute(panic, "error.fingerprint").unwrap();
    assert!(fingerprint.contains("@src/tests.rs:"), "{fingerprint}");
}

#[tokio::test]
async fn a_framework_error_exports_laravels_summary_instead_of_its_text() {
    let logs = export("/json").await;
    let [error] = exceptions(&logs)[..] else {
        panic!("expected one exception record");
    };

    assert_eq!(
        attribute(error, "exception.message").as_deref(),
        Some("JSON error")
    );
    assert_eq!(attribute(error, "error.type").as_deref(), Some("json"));
    let exported = exported_text(&logs);
    assert!(!exported.contains("sk-live-secret-123"), "{exported}");
}

#[tokio::test]
async fn laravel_lines_export_only_the_fields_laravel_exports() {
    let logs = export("/framework-fields").await;
    let line = logs
        .iter()
        .find(|log| log.record.body().map(super::text).as_deref() == Some("Request failed"))
        .expect("the framework line");

    assert!(attribute(line, "status").is_some());
    assert!(attribute(line, "url").is_none());
}

#[tokio::test]
async fn a_task_panic_awaited_with_the_question_mark_is_recorded_once() {
    let logs = export("/awaited-panic").await;
    let exceptions = exceptions(&logs);

    assert_eq!(exceptions.len(), 1, "{}", exported_text(&logs));
    assert_eq!(
        exceptions[0].record.severity_number(),
        Some(Severity::Fatal)
    );
}

#[tokio::test]
async fn a_wrapped_framework_error_still_exports_only_the_summary() {
    let logs = export("/json-context").await;
    let [error] = exceptions(&logs)[..] else {
        panic!("expected one exception record");
    };

    assert_eq!(attribute(error, "error.type").as_deref(), Some("json"));
    let exported = exported_text(&logs);
    assert!(!exported.contains("sk-live-secret-123"), "{exported}");
}

fn app_with_route_header() -> Application {
    Application::configure()
        .for_testing(env!("CARGO_MANIFEST_DIR"))
        .with_routing(|routing, _| {
            routing.api(|route| {
                route.get("/orders/{order}", async || "ok");
            });
        })
        .with_middleware(|middleware, _| {
            middleware.api(|api| {
                api.append(route_header);
            });
        })
        .create()
}

#[tokio::test]
async fn a_response_names_the_route_that_handled_it() {
    let app = app_with_route_header();

    app.get("/api/orders/42")
        .await
        .assert_header("x-everr-route", "/api/orders/{order}");
}

#[tokio::test]
async fn a_request_that_matches_no_route_gets_no_route_header() {
    let app = app_with_route_header();

    // Laravel's fallbacks answer only `GET` and `HEAD`, so a `POST` matches no route at all.
    app.post("/api/nothing-here")
        .await
        .assert_header_missing("x-everr-route");
}

#[tokio::test]
async fn an_unknown_api_page_gets_laravels_fallback_route() {
    let app = app_with_route_header();

    app.get("/api/nothing-here")
        .await
        .assert_header("x-everr-route", "/api/{fallback}");
}
