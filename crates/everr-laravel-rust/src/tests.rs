use laravel::Application;
use laravel::testing::prelude::*;
use opentelemetry::logs::Severity;
use opentelemetry_sdk::logs::{InMemoryLogExporter, SdkLoggerProvider};
use tracing_subscriber::layer::SubscriberExt as _;

use super::{LaravelErrors, bridge, report_unhandled_panics};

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
    let stack = attribute(panic, "exception.stacktrace").unwrap();
    assert!(stack.contains("src/tests.rs:"), "{stack}");
}
