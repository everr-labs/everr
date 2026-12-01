use laravel::Application;
use laravel::testing::prelude::*;
use opentelemetry::logs::Severity;
use opentelemetry_sdk::logs::{InMemoryLogExporter, SdkLoggerProvider};
use tracing_subscriber::layer::SubscriberExt as _;

use super::{LaravelErrors, bridge, report_unhandled_panics, route_header};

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
    route.get("/slow-query", async || {
        // The shape of SQLx's slow-statement warning, which quotes the statement.
        tracing::warn!(target: "sqlx::query", "slow statement: SELECT id FROM users WHERE email = 'taylor@example.com'");
        "ok"
    });
    route.get("/ok", async || {
        tracing::info!("order.lookup.done");
        "ok"
    });
}

/// Sends `path` to a Laravel app that logs through this crate, and returns the exported records.
async fn export(
    path: &str,
) -> Vec<opentelemetry_sdk::logs::in_memory_exporter::LogDataWithResource> {
    // As `run` does, before Laravel installs its own hook.
    report_unhandled_panics();
    let app = Application::configure()
        .for_testing(env!("CARGO_MANIFEST_DIR"))
        // Laravel logs request lines at `info` only in local development.
        .with_env("APP_ENV", "local")
        .with_routing(|routing, _| {
            routing.api(routes);
        })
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

fn attribute(
    log: &opentelemetry_sdk::logs::in_memory_exporter::LogDataWithResource,
    key: &str,
) -> Option<String> {
    log.record
        .attributes_iter()
        .find(|(name, _)| name.as_str() == key)
        .map(|(_, value)| super::text(value))
}

#[tokio::test]
async fn a_failed_request_is_exported_as_an_exception_grouped_by_where_it_failed() {
    let logs = export("/boom").await;
    let error = logs
        .iter()
        .find(|log| attribute(log, "exception.type").is_some())
        .expect("an exception record");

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
async fn a_panic_is_exported_once_as_a_fatal_exception_at_the_panic_location() {
    let logs = export("/panic").await;
    let exceptions = logs
        .iter()
        .filter(|log| attribute(log, "exception.type").is_some())
        .collect::<Vec<_>>();
    let [panic] = exceptions[..] else {
        panic!("expected one exception record, got {}", exceptions.len());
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
    assert!(
        logs.iter()
            .all(|log| attribute(log, "exception.type").is_none())
    );
}

#[tokio::test]
async fn an_errors_causes_are_exported_in_its_stacktrace() {
    let logs = export("/upstream").await;
    let error = logs
        .iter()
        .find(|log| attribute(log, "exception.type").is_some())
        .expect("an exception record");

    let stack = attribute(error, "exception.stacktrace").unwrap();
    assert!(stack.contains("Caused by: connection reset"), "{stack}");
}

#[tokio::test]
async fn laravel_lines_are_exported_unless_they_quote_message_content() {
    let logs = export("/sms").await;
    let exported = logs
        .iter()
        .map(|log| format!("{:?}", log.record))
        .collect::<Vec<_>>()
        .join("\n");

    assert!(exported.contains("GET /api/sms 200"), "{exported}");
    assert!(!exported.contains("+15555550123"), "{exported}");
}

#[tokio::test]
async fn sqlx_statement_lines_stay_local() {
    let logs = export("/slow-query").await;
    let exported = logs
        .iter()
        .map(|log| format!("{:?}", log.record))
        .collect::<Vec<_>>()
        .join("\n");

    assert!(exported.contains("GET /api/slow-query 200"), "{exported}");
    assert!(!exported.contains("taylor@example.com"), "{exported}");
}

#[tokio::test]
async fn a_panic_laravel_does_not_catch_is_exported_as_a_fatal_exception() {
    let logs = export("/spawn").await;
    let panic = logs
        .iter()
        .find(|log| attribute(log, "exception.type").is_some())
        .expect("an exception record");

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

fn exceptions(
    logs: &[opentelemetry_sdk::logs::in_memory_exporter::LogDataWithResource],
) -> Vec<&opentelemetry_sdk::logs::in_memory_exporter::LogDataWithResource> {
    logs.iter()
        .filter(|log| attribute(log, "exception.type").is_some())
        .collect()
}

fn exported_text(
    logs: &[opentelemetry_sdk::logs::in_memory_exporter::LogDataWithResource],
) -> String {
    logs.iter()
        .map(|log| format!("{:?}", log.record))
        .collect::<Vec<_>>()
        .join("\n")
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

    app.get("/api/nothing-here")
        .await
        .assert_header_missing("x-everr-route");
}
