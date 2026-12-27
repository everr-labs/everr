---
name: everr-setup-telemetry
description: Set up, extend, or repair OpenTelemetry instrumentation and export to Everr. Use for missing or duplicate signals, exporter failures, or temporary debug instrumentation. For investigating application behavior with existing telemetry, use everr-use-telemetry.
---

# Setup Telemetry with Everr

## Core methodology

Guide the user to choose what they want to observe or delegate a basic setup to you. Translate those goals into services, code paths, and telemetry signals using your observability expertise.
Use the Everr CLI to validate and debug instrumentation against the selected destination: the local collector or the selected remote installation. Configure only the environments requested by the user, but always document both local and remote configuration and explain production activation in the final response. Documentation covers how to use telemetry beyond the environment validated during this run; it does not imply that production has been configured or deployed. Remote destinations include Everr Cloud and self-hosted installations. Keep `deployment.environment.name` tied to the application environment.
If the user wants to setup alerting rules on that telemetry (and dashboards or runbooks), use the `everr-setup-resources` skill.

## Default Workflow

### Step 0 - Select the destination and check prerequisites

1. Honor the requested destination. Default development and test work to the local collector; use the repository's selected remote installation for requested production setup or an explicit remote choice. If both environments are requested, configure and validate each separately.
2. Ensure the `everr` CLI is installed and accessible.
3. For local export, run `everr local status`. If stopped, run `everr local start -d --no-open` and check status again. Use the returned `otlp:` and `ui:` URLs. If the collector cannot start, resolve the reported problem or ask the user whether to repair it or switch to a remote installation. Switch only when the user has chosen that destination.
4. For remote setup or connection troubleshooting, follow [Remote setup](references/remote-setup.md) to resolve the saved target and `ingestEndpoint` with `everr cloud status --json`. Persist the exporter settings and telemetry documentation for later sessions. A local collector is not required for this branch.

### Step 1 - Plan the instrumentation

1. Inspect the services, frameworks, development and production runtimes, and existing OTel setup. In a monorepo, distinguish runnable apps and services from shared libraries, and identify the request or job flows connecting them.
2. Reuse the user's stated goals, scope, and delegated choices. A specific extension or repair already establishes its observation goal; ask only about missing decisions that change the work.
3. When the request leaves what to observe unspecified, follow [Choose what to observe](references/instrumentation-planning.md). Offer a basic autopilot setup and a guided, targeted setup using concrete options from the repository. Selecting packages answers where to instrument; coverage still needs to be selected or delegated before editing instrumentation.
4. Before installing dependencies or editing instrumentation, show the user a concise implementation plan grouped by each selected service or runtime, including in autopilot mode. For each service, state:
   - **Coverage:** what the user will be able to observe, the targeted operations or code paths, and the signals that answer those questions.
   - **Changes:** which existing instrumentation will be reused, what will be added or repaired, and the main files, dependencies, or configuration involved.
   - **Export:** the selected environment, destination, and how export will be activated.
   - **Validation:** the path to exercise, the expected telemetry to query in Everr, and the build or typecheck to run.
5. Identify connections between selected services, such as browser-to-API trace propagation or producer-to-worker context, and any shared-library changes supporting them. Keep distinct runtimes visible even when they live in the same package.
6. Planning is complete when the target runtimes are established, coverage is delegated to the baseline or defined by selected goals, and the per-service plan has been shown to the user. Resolve any remaining scope decision with the user, then proceed without a separate approval round unless they requested one.

### Step 2 - Instrument the codebase

#### Choose the instrumentation path

Classify each targeted service and signal after inspecting the existing setup:

- **New setup:** No instrumentation setup exists in the targeted runtime. Add the smallest setup supported by the runtime for the requested signals.
- **Extend:** A working setup exists, even if the requested signal is new. Reuse its providers, exporters, and startup hooks where applicable; add only the missing instrumentation or signal.
- **Repair:** Expected telemetry is missing, incorrect, or duplicated. Reproduce the symptom and locate the failing stage: emission, processing/sampling, export, ingestion, or query selection. Make the smallest correction supported by that evidence and complete the [Repair validation gate](rules/validation.md#repair-validation-gate).

Preserve working signals and existing destinations outside the task. Add another provider or exporter only when the requested signal or runtime requires it, and explain why the existing pipeline cannot serve that signal.

#### Apply and validate

1. Read the guidance selected by the table below before editing instrumentation. Resolve the required service identity, environment, endpoint, and authentication values before applying the plan.
2. Apply the plan for the selected services, signals, environments, and destination. Adapt runtime examples to that scope; their production configuration is conditional on a production request.
3. Gate local-only exporters so local collector URLs do not ship in production bundles. For a local-only task, preserve existing production export configuration and do not add remote ingest or require production credentials. For remote export, follow [Remote setup](references/remote-setup.md).
4. Exercise the instrumented path and complete [Validation](rules/validation.md) against the selected destination. Use `everr local query` for local export and `everr cloud query` for remote export.
5. Run the project's production build (or its typecheck when no build exists). Dev servers skip strict type checking, so telemetry that flows in dev can still break the build. Running this check does not require configuring or deploying production telemetry.
6. Claim success only for environments where fresh query results prove ingestion from the exercised path and the build check passes. If deployment or credentials are unavailable, report the configuration as prepared and identify the remaining validation.
7. Update the project's README under **Telemetry**, following [Telemetry documentation](references/telemetry-documentation.md). Include configuration for the local collector and the selected remote installation, even when only one destination was exercised. Check the documented variables and activation steps against the implementation before handing off.

#### Select guidance

Read the rules matching the change. Use the contents links in long references to reach the relevant sections; signal-specific examples apply only to signals in the plan.

| When                                                                                                        | Read                                                                                                |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Resolving or changing service identity, environment, endpoint, or authentication                            | [Resolve configuration values](rules/resolve-values.md)                                             |
| Adding or changing service resource attributes                                                              | [Resources](rules/resources.md)                                                                     |
| Adding or changing captured data or redaction                                                               | [Sensitive data](rules/sensitive-data.md)                                                           |
| Adding or changing spans, context propagation, or span status                                               | [Spans](rules/spans.md)                                                                             |
| Adding or changing structured logs or trace correlation                                                     | [Logs](rules/logs.md)                                                                               |
| Adding or changing metric instruments, units, or attributes                                                 | [Metrics](rules/metrics.md)                                                                         |
| Capturing errors without an `@everr` SDK, for example in Python, Go, or Java; Laravel Go has its own rule   | [Error tracking](rules/error-tracking.md)                                                           |
| Setting up a generic Node.js service, CLI, worker, or test runner; framework-specific rules take precedence | [Node.js](rules/nodejs.md)                                                                          |
| Instrumenting Next.js App Router on the Node.js runtime                                                     | [Next.js](rules/nextjs.md)                                                                          |
| Instrumenting a browser app that is not wrapped in Electron or Tauri                                        | [Browser](rules/browser.md)                                                                         |
| Wiring a Vite SSR app on Node.js                                                                            | [Vite SSR](rules/vite-ssr.md), plus Node.js and Browser for the halves being changed                |
| Joining browser and server traces, including in Next.js                                                     | [Browser/server trace joining](rules/vite-ssr.md#the-seam-joining-browser-and-server-traces)        |
| Instrumenting TanStack Start                                                                                | [TanStack Start](rules/tanstack-start.md), plus Vite SSR and the rules for the halves being changed |
| Instrumenting Next.js Server Actions, TanStack Start server functions, or equivalent framework functions    | [Server functions](rules/server-functions.md), alongside the framework and Spans rules              |
| Instrumenting Tauri v2 with Rust and a frontend using IPC                                                   | [Tauri](rules/tauri.md), plus Rust for backend instrumentation                                      |
| Instrumenting Electron main and renderer processes using IPC                                                | [Electron](rules/electron.md), plus Node.js for main-process instrumentation                        |
| Instrumenting a Rust service or backend                                                                     | [Rust](rules/rust.md)                                                                               |
| Instrumenting a program written in Blood                                                                    | [Blood](rules/blood.md)                                                                             |
| Instrumenting a PHP app on PHP-FPM; framework-specific rules take precedence after its setup sections       | [PHP](rules/php.md)                                                                                 |
| Instrumenting Laravel on PHP-FPM, including queue workers and Horizon                                       | [Laravel on PHP-FPM](rules/laravel-php.md), plus the setup sections of PHP                          |
| Instrumenting a Symfony app on PHP-FPM, its console commands, or Messenger workers                          | [Symfony](rules/symfony.md), plus the setup sections of PHP                                         |
| Instrumenting a Laravel Go app (`go.laravel.com` in `go.mod`)                                               | [Laravel Go](rules/laravel-go.md)                                                                   |
| Adding continuous profiling (CPU, heap) to a service                                                        | [Profiles](rules/profiles.md)                                                                       |
| Exporting to the selected remote installation or documenting how to activate it in production               | [Remote setup](references/remote-setup.md)                                                          |
| Verifying any instrumentation change                                                                        | [Validation](rules/validation.md)                                                                   |

#### Instrumentation rules

OpenTelemetry clients can export directly to the local collector. No wrapper is needed for instrumented apps.

For a new setup, or the missing pieces of an extension:

- Add any missing SDK or OTLP/HTTP exporter components and ensure a clear `service.name`.
- Check for official or community auto-instrumentation that matches the runtime and libraries before writing custom instrumentation.
- Load instrumentation before importing HTTP, database, queue, or framework modules.
- Add spans around entry points and I/O boundaries when auto-instrumentation is not enough.
- Capture errors as structured telemetry, not only terminal output.
- Redact secrets, tokens, emails, request bodies, auth headers, cookies, and raw customer payloads before export.
- Prefer instrumenting the app's existing structured logger or adding targeted OTel logs at important boundaries. Do not monkey-patch `console.*` or mirror all console output into telemetry unless it is temporary, development-gated, redacted, and bounded to the specific path being verified.

### Step 3 - Summarize the setup and guide the next use

Write the final response in the user's language. Lead with the outcome: what they can now observe in Everr, or what is prepared but still awaits validation. Keep the handoff concise, with four parts:

#### What changed

- Name the services, signals, and code paths added or repaired, and explain what they help the user understand, such as request latency, failed jobs, or frontend errors.
- State the destination and environment for each setup. Link the main configuration or instrumentation files and explain how export is enabled, including any required environment variable names, without exposing credentials.
- Link the README's **Telemetry** section containing both local and remote configuration.
- For repairs, identify the cause and correction. For temporary debug instrumentation, state its activation and removal conditions.

#### What was verified

- Summarize fresh query evidence from the exercised path: service, environment, time window, correlation marker when used, and a representative result such as a span, log, metric, or trace ID. Include the build or typecheck command and result. Use compact evidence rather than a transcript of every query.
- Label each requested environment as verified or still awaiting validation. Explain any missing prerequisite and avoid implying that a successful local run proves remote or production ingestion.

#### Production with the selected installation

Always include this part, including after a local-only setup. Give a short, actionable production checklist for each distinct runtime configuration using [Telemetry documentation](references/telemetry-documentation.md#production-checklist): exact endpoint and variable names, the appropriate API key and where to configure it, required build or restart steps, and how to verify remote ingestion. State any code changes still needed before these settings can work. Include the key steps in the response itself as well as linking the README. Distinguish documented instructions, configuration ready to activate, and verified production ingestion; when production is already verified, summarize the settings in use and how to verify future deployments.

#### What's next

Prioritize a few concrete actions based on this setup:

1. **Finish any pending activation or validation.** If a restart, credential, or deployment is still needed, state the exact next action and how ingestion will be checked afterward. Use commands and configuration names established during the task. When setup is verified, start directly with exploring the data.
2. **Open the data in Everr.** Link the relevant signal pages and tell the user which service, environment, and time range to select and what to look for from the exercised path. For local export, use the `ui:` base URL returned by `everr local status` with `/traces?from=now-1d&to=now`, or `/logs?from=now-1d&to=now`, including only the relevant signals. For remote export, use the `url` from connection discovery or a verified telemetry page URL for the selected organization. Use verified filter URL syntax or describe the filters in text.
3. **Use the telemetry to answer a real question.** Give one or two ready-to-send prompts tailored to the instrumented service, environment, destination, and available signals. Introduce them as things the user can ask their agent next with `everr-use-telemetry`. For example, adapt "Use Everr local telemetry to explain which spans made the latest checkout request in checkout-api slow" or "Use the selected remote installation to investigate recent production errors in checkout-api and correlate their logs with traces." Resolve example names to the actual setup and suggest only investigations supported by its telemetry.

When ongoing monitoring fits the user's goal and remote telemetry is available, suggest a specific dashboard, alert, or runbook as an optional follow-up with `everr-setup-resources`. Tie it to a useful question and an observed signal. Present follow-ups as suggestions; execute them only when they are already part of the requested scope.

## Command Choice

| Need                                                         | Command                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------- |
| Check collector state                                        | `everr local status`                                                |
| Start the CLI collector                                      | `everr local start`                                                 |
| Get the local OTLP/HTTP endpoint                             | `everr local status`                                                |
| Verify local telemetry arrived                               | `everr local query "<SQL>"`                                         |
| Discover a remote connection during setup or troubleshooting | `everr cloud status --json`                                         |
| Authenticate remote query access when needed                 | The CLI's login hint or the installation's onboarding login command |
| Verify remote telemetry arrived                              | `everr cloud query "<SQL>"`                                         |
| Capture build/lint output                                    | `everr wrap -- <command>`                                           |

For local export, keep the endpoint as `<otlp-url-from-status>` in plans and example commands until you have actual status output.

Both query commands accept ClickHouse-style SQL. Query the store receiving the telemetry.

## Debug Telemetry

Use debug telemetry when normal telemetry does not explain local behavior yet.

- Emit it at debug level or behind a development flag.
- Include concrete attributes: route, command, job id, test name, feature, user-safe identifiers, branch, commit, and correlation ids when available.
- Prefer one useful log or span at each boundary over many noisy messages inside loops.
- Remove or gate anything that should not be present in production.

Do not optimize local debug telemetry for storage cost. Rich local evidence is usually cheaper than another round of guessing.

## Common Mistakes

| Mistake                                                                              | Fix                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Naming a likely collector URL such as a default localhost port before reading status | Use `<otlp-url-from-status>` in plans and examples until `everr local status` returns the actual endpoint.                                                                                                         |
| Adding a run, request, or test marker but querying only by service and time          | Filter the query by the marker too, or do not claim the marker proved freshness.                                                                                                                                   |
| Mirroring every `console.*` call into logs                                           | Prefer targeted OTel logs or the app's structured logger; any bridge must be temporary, gated, redacted, and bounded.                                                                                              |
| Verifying by UI visibility or absence of exporter errors                             | Query the selected destination with `everr local query` or `everr cloud query` and show rows from the exercised path.                                                                                              |
| Validating only against the dev server                                               | Run the production build too; strict type checking is skipped in dev, and OTLP exporter `headers` options are a common casualty (a conditional headers value uses `undefined` for the keyless branch, never `{}`). |
| Exposing `EVERR_INGEST_KEY` to the browser                                           | Browsers use a public origin-bound ingest key (`rules/browser.md`); secret keys stay server-side.                                                                                                                  |
