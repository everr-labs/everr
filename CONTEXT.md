# Everr

Software delivery intelligence for developers and AI agents: the same OpenTelemetry data — local, CI, and production — exposed behind a read-only SQL surface. This glossary fixes the canonical word for each domain concept so code, docs, and conversation stay aligned.

## Language

### Tenancy & access

**Organization**:
The top-level account that owns telemetry, dashboards, alerts, runbooks, members, and API keys. The unit of billing and access control.
Known limitation: there is currently no independent flow for deleting an Organization.
_Avoid_: workspace, account, tenant (see Tenant)

**Tenant**:
The data-isolation dimension that keeps one Organization's telemetry separate from another's. Conceptually one-to-one with Organization, but named separately because isolation is enforced along this axis.
_Avoid_: using Tenant as a plain synonym for Organization

**Active organization**:
The single Organization a session — or a connected client — is currently acting as; its telemetry is what queries read. For an MCP connection it is chosen when access is authorized and stays fixed for that connection.
_Avoid_: last-used organization, current org, default org

**Organization settings**:
Settings that apply to an Organization, including its identity, Members, API Keys, and third-party integrations. For a Cloud Organization, they also include its Plan and billing.
_Avoid_: Account settings

**Account settings**:
Settings for a User's personal account that apply across their Organization Memberships.
_Avoid_: Organization settings

**User**:
A person who uses Everr, typically the developer working on the code. Everr is built for Users and Agents at the same level: its telemetry is meant to be equally usable by a human and by an AI, neither above the other. A User can belong to zero or more Organizations through Memberships.
_Avoid_: end user, customer

**Membership**:
The relationship between a User and an Organization. It grants access and carries one or more roles.
_Avoid_: seat, access record

**Member**:
A User who belongs to an Organization through a current Membership. Access is decided by the current Membership, not by membership at the time access was granted.
_Avoid_: collaborator, Membership

**Owner**:
The Membership role with full control of an Organization. A Pro Organization can have multiple Owners. A Hobby Organization has one Member, who is its Owner.
_Avoid_: creator, administrator

**Plan**:
The Organization's Plan, Hobby or Pro, which determines its available capabilities. A User has no independent Plan across their Organizations.
_Avoid_: Tier, User plan, subscription status

**Polar Product**:
The billing-provider configuration used to sell a Plan in one deployment environment. Its identifier differs between environments, while Polar retains each subscription's agreed price. A Polar Product does not define application capabilities directly.
_Avoid_: Plan, price

**Hobby**:
The free, individual Plan with only its Owner as a Member. A User can own at most one Hobby Organization, independently of Memberships in Pro Organizations; a Hobby Organization may have no billing-provider customer or an inactive subscription.
_Avoid_: Free (synonym; use Hobby)

**Pro**:
The paid Plan that supports collaboration between multiple Members and requires an active subscription. Pro has no trial.
_Avoid_: Team (synonym; use Pro)

**Suspended Organization**:
A Pro Organization whose subscription is no longer active. Its recovery page provides payment-method updates and a downgrade process.
_Avoid_: Hobby Organization, deleted Organization

**Provisioned organization**:
An Organization whose data access has been prepared and verified. Provisioning readiness is independent of its subscription and whether it has ingested telemetry.
_Avoid_: activated Organization, paid Organization

**Billing details**:
The legal name, tax identifier, billing email, and postal address used to bill an Organization. They may differ from the Organization's display name.
_Avoid_: billing data, billing profile, Organization name

**Billing email**:
The Organization-specific email address used by the billing provider to identify the Organization's customer and send billing communications. It is independent from every Member's account email and must be unique across billable Organizations.
_Avoid_: owner email, User email, contact email

**Project**:
A namespace within an Organization for dashboards, alerts, and runbooks, so different teams can reuse the same name without colliding. Defaults to `default`.
_Avoid_: namespace, team

**API Key**:
An Organization-scoped credential with two capabilities: sending telemetry (ingest) and managing resources as code (apply).
_Avoid_: token, secret

### Surfaces & origins

Telemetry comes from three **origins** — Local, CI, and Production — and is read through two surfaces: the local Collector and the Cloud backend. CI and Production telemetry live in the Cloud; Local telemetry lives in the Collector.

**Local**:
Telemetry originating from a developer's machine — dev server, tests, or wrapped commands — received and stored by the local Collector.
_Avoid_: dev, development

**CI**:
Telemetry originating from GitHub Actions, captured automatically as CI runs.
_Avoid_: pipeline

**Production**:
Telemetry originating from live services, sent to the Cloud over OTLP.
_Avoid_: prod, cloud (Cloud is the backend, not this origin)

**Cloud**:
Everr's hosted backend — where CI and Production telemetry is stored and queried. A query surface, not an origin.
_Avoid_: production, hosted, server

**Collector**:
The local sidecar service that receives OpenTelemetry data over OTLP and stores it for on-the-spot querying. The local counterpart to the Cloud.
_Avoid_: agent (an Agent is an AI assistant here), receiver

**Ingestion**:
Receiving telemetry over OTLP and storing it, into either the Collector or the Cloud.
_Avoid_: collection, intake

### Signals

**Signal**:
Collective term for traces, logs, and metrics — the runtime data Everr captures.
_Avoid_: telemetry data, observability data, runtime data

**Trace**:
A tree of spans describing one operation or request. A CI run is represented as a Trace.
_Avoid_: request flow

**Span**:
A single operation within a Trace, carrying timing, status, and attributes.

**Log**:
A timestamped text record emitted during execution, optionally linked to a Trace.
_Avoid_: output, log line

**Metric**:
A numerical time-series measurement, such as a gauge, counter, or histogram.

### Browser telemetry

**WebSDK**:
The browser SDK entry point: constructing it (`new WebSDK({...})`) wires transport, identity, and the configured Instrumentations in one step, with no separate start. `shutdown()` tears everything down. A consent change calls `setAnonymized()` on the live client. Inert on the server and in keyless production builds. The web counterpart to OTel's NodeSDK.
_Avoid_: init (former name), client, browser SDK instance

**Instrumentation**:
A capture source composed into the WebSDK: the only way the browser SDK captures anything. Built-ins are errors, pageviews, interactions, performance, and network; `sampled` wraps one to capture a fraction of Sessions. OTel's word for exactly this, though Everr's contract is deliberately a bare setup function, not OTel JS's class-shaped interface.
_Avoid_: plugin (former name), integration, capture source (informal)

**Analytics event**:
A browser interaction or page lifecycle moment captured as a Log with an event name (`everr.browser.page_view`, `everr.browser.interaction.click`, and the like). Not a separate signal kind: analytics events are Logs.
_Avoid_: autocapture event, tracking event

**Session**:
One continuous visit, identified by a random `session.id`. In Anonymized mode it lives only in JS memory (a page load plus its SPA navigations); in Consented mode it persists with a 30-minute inactivity timeout. The top-level analytics unit.
_Avoid_: visit

**Visitor**:
A browser identified across Sessions by a random stored `visitor.id`. Exists only in Consented mode; Anonymized mode sends no visitor id.
_Avoid_: person, device id, anonymous user

**Anonymized mode**:
The default browser SDK mode (`anonymized: true`): no cookies, no localStorage read, write or removal, no `everr.visitor.id`, no `user.*` from `identify()`, and an in-memory Session only. It does not change the resource attributes or what the host adds itself, and the host decides whether a banner is needed. What the homepage runs.
_Avoid_: Cookieless mode (former name), anonymous mode, bannerless mode

**Consented mode**:
The browser SDK mode entered after explicit consent (`anonymized: false`): persistent Visitor id, durable Sessions, and identify() stamping `user.*` attributes on subsequent events. Reversible: `setAnonymized(true)` deletes the stored ids and starts a new Session.
_Avoid_: identified mode, cookie mode

### Session recording

**Recording**:
The DOM history of a page captured by the `recording()` Instrumentation with rrweb, kept in memory and sent only as Clips. Masked and Blocked in the browser before it enters memory.
_Avoid_: session replay (the product feature, not the data), video, screen capture

**Mask**:
To replace text, an input value, or an attribute value in a Recording with asterisks of the same length, keeping the element. All text, inputs, and the sensitive attributes are Masked by default; passwords always.
_Avoid_: redact, scrub, hide

**Block**:
To replace an element in a Recording with an empty placeholder of the same size, so none of its content is captured. Media and `.everr-no-capture` regions are Blocked by default.
_Avoid_: mask (which keeps the element), exclude

**Stream**:
The in-memory buffer of one page's Recording, as Generations. It aims for the last 5 minutes and 10 MB, and always keeps the newest Generation, so that one can be older or larger. Each event leaves the page at most once, in a Segment of the Stream. A page has one Stream at a time, with a random `everr.recording.stream.id` and one Session id: that of the page load, or for a later Stream that of its first Clip. `clearIdentity()` ends the Stream, drops what it holds, and starts a new one.
_Avoid_: buffer (informal), session recording

**Generation**:
The events of a Stream from one full snapshot up to the next. A new one starts at the first change 30 seconds after the last snapshot, so an idle page keeps one. The Stream drops whole Generations, oldest first, and always keeps the newest.
_Avoid_: checkout (rrweb's word for taking the snapshot)

**Clip**:
A time range of a Stream that leaves the page: automatically on an error, a 5xx response, or a request that gets no response (the last 60 seconds and the next 10), or from `recorder.emitClip()` or `recorder.startClip()`. `startClip()` without `last` covers the call to `end()`; with `last` it reaches back to the start of a Generation. Its opening Segment carries its id; the Clip sends only the Segments the Stream has not sent yet, and its close always sends a Segment, empty when nothing changed. Clips that overlap form a run. A reader finds a Clip as the Segments of one Stream with the same `everr.recording.clip.start`, from that start to the last `everr.recording.segment.end`. Its id and trigger are those of the first Clip that opened in the run, and a run whose opening Segment was lost is not a Clip.
_Avoid_: recording (the whole history), snippet, replay

**Segment**:
One OTLP Log (`everr.browser.recording.segment`) that carries part of a Stream as a JSON array of rrweb events, about 950 KB at most, inside one Generation. Its time is that of its first event. Ordered by `everr.recording.segment.index`. It says that the Stream is complete from `everr.recording.clip.start`, the start of its run of Clips, through `everr.recording.segment.end`. An event larger than one Segment goes in Pieces.
_Avoid_: chunk, batch, part

**Piece**:
A Segment that carries a slice, cut between characters, of one rrweb event too large for a Segment. The Pieces of an event are consecutive and share `everr.recording.event.index`; the reader joins them in `everr.recording.event.piece` order before parsing the event.
_Avoid_: chunk, fragment

**Replay**:
Playing back the Segments of a Clip's Stream from the `everr.recording.clip.start` of its run, in an rrweb player.
_Avoid_: playback video, recording

### CI

**CI run**:
A single GitHub Actions workflow execution, captured as a Trace with status, timing, cost, and flakiness. (Stored as the trace's root span in ClickHouse; "workflow run" is GitHub's name for it.)
_Avoid_: build, pipeline, run (on its own)

**Job**:
A unit within a CI run that executes on a Runner and contains an ordered sequence of Steps.

**Step**:
A single command or action within a Job.
_Avoid_: action

**Attempt**:
The retry iteration of a CI run or Job; the first execution is attempt 1.
_Avoid_: retry count

**Runner**:
The machine that executes a Job, such as `ubuntu-latest` or a self-hosted runner.
_Avoid_: machine, agent

**Flaky test**:
A test whose outcome varies for the same code — sometimes passing, sometimes failing.
_Avoid_: intermittent failure

### Resources as code

**Dashboard**:
A grid of Panels for visualizing telemetry, defined as code and reconciled with apply.

**Built-in dashboard**:
A Dashboard that ships with Everr: fully openable and live, but read-only and never materialized per-Organization. The counterpart to "Your dashboards" (user-defined ones). Creating something editable from a Built-in dashboard happens only by handing off to an Agent, never in the UI.
_Avoid_: template (former framing), preset, sample dashboard

**Panel**:
The configured unit within a Dashboard or Runbook — a query plus a chosen Visualization and its placement in the grid. The Panel is the config; the Visualization is how it draws.
_Avoid_: widget, chart (a chart is one Visualization kind, not the Panel)

**Visualization**:
The render kind a Panel uses to display its query result — TimeSeriesChart, BarChart, Table, StatChart, GaugeChart, and the like. Distinct from Panel: many Panels can share one Visualization kind, and switching a Panel's Visualization leaves the query intact.
_Avoid_: chart (one kind, not the category), viz (informal), panel type

**Runbook**:
A multi-page Markdown document with embedded Panels and shared variables — the umbrella concept for any such as-code document, whether used for incident response, an agent skill, or an investigation doc.
_Avoid_: Notebook (former name — renamed June 2026; see ADR 0002). Still accepted in config for back-compat: `kind: Notebook` ≡ `kind: Runbook` and `.notebook.yaml` is recognized, but `Runbook` is canonical everywhere new.

**Apply**:
The idempotent operation (`everr apply`) that reconciles the Dashboards, Alert rules, and Runbooks in a directory to match their as-code definitions.
_Avoid_: deploy, sync, push

**Preview**:
A temporary, isolated projection of a branch's as-code resources. Its alerts are evaluated without sending notifications, and all resources owned by the Preview expire together.
_Avoid_: preview namespace, environment

**Repoid**:
The stable identity that scopes ownership: every dashboard, alert, and runbook is owned by exactly one Repoid, and apply only ever touches resources under it. Inferred from the repository's `origin` remote (normalized to the `host/owner/repo` slug) unless a Manifest pins one explicitly.
_Avoid_: repo id, ownership key

**Ownership boundary**:
The set of live resources sharing one Repoid — what apply reconciles a directory against, and prunes within. Adopt moves individual resources across boundaries.
_Avoid_: reconcile scope, prune boundary (informal, code-level)

**Manifest**:
The optional `everr.yaml` file that pins a directory's Repoid explicitly, overriding the one inferred from the `origin` remote. The escape hatch for repositories without a usable remote or that need a fixed identity.
_Avoid_: config file, everr.yaml (name the concept, not the filename)

**Adopt**:
Taking over resources another Repoid owns by re-applying them under yours (`everr apply --adopt`). Deliberately targeted: only the resources present in the applied tree change owner; everything else the other Repoid owns is left untouched.
_Avoid_: take over, claim

### Alerting

**Alert rule**:
The as-code definition (the `AlertRule` config kind) that evaluates a query on a schedule against a Condition and tracks one Alert instance for each result series.
_Avoid_: monitor, alert definition (a schema-level name), "alert" alone for the rule (ambiguous with a firing instance)

**Condition**:
The threshold expression an Alert rule compares its query result against. A property of the rule only.
_Avoid_: matcher (label matching, a different thing), trigger

**Alert instance**:
The per-series state an Alert rule tracks: one instance for each distinct label set the rule's query returns, with a stable identity across evaluations. Its states are inactive, Pending, and Firing.
_Avoid_: alert (ambiguous), series

**Severity**:
The rule-declared importance of its alerts: info, warning, or critical.
_Avoid_: priority, level

**Breaching**:
An Alert instance whose current value satisfies the rule's Condition. Breaching includes both Pending and Firing instances.
_Avoid_: active (ambiguous), firing (a narrower state)

**Pending**:
A Breaching Alert instance whose Condition has not yet held for the required duration. The clock restarts if the condition clears or the rule goes unobserved.

**Firing**:
A Breaching Alert instance whose Condition has held for the required duration and is eligible for notification.
_Avoid_: breaching (a broader state)

**Resolved**:
A previously Firing Alert instance whose Condition cleared. A notifying transition: recovery is announced to the same channels that were paged.
_Avoid_: closed (an end without a notifying recovery)

**Closed**:
An Alert instance whose Episode ended without a notifying recovery, always with a reason: the pending window cleared, the labels changed, or the rule was paused or deleted (or its Preview removed). Nobody is paged for a closure.
_Avoid_: resolved (a notifying recovery)

**Episode**:
One continuous breach of an Alert instance, from leaving inactive (entering Pending or Firing) until it is Resolved or Closed. The unit of incident duration and of history grouping.
_Avoid_: incident (broader, cross-alert), occurrence

**Paused**:
An Alert rule taken out of evaluation entirely: it cannot fire, resolve, or degrade, its open instances are Closed, and resuming starts from live data with no backfill of the gap.
_Avoid_: muted (still evaluated), disabled, inactive (an instance state)

**Muted**:
An Alert rule that is evaluated but never notifies. Today only Preview copies are Muted. A property of the rule, unrelated to Silences.
_Avoid_: paused (not evaluated at all), suppressed (one notification's terminal decision)

**Degraded**:
An Alert rule whose query is failing, so nothing is evaluated: nothing new can fire and its numbers stop moving until the query recovers.
_Avoid_: unhealthy, broken

**Triage**:
The surface for what needs attention now: only rules with Breaching instances, with their delivery and silence facts alongside.
_Avoid_: overview, inbox

**Matcher**:
A label-matching expression (label, operator, value) used by Silences to select alerts. Equality operators only.
_Avoid_: condition (the rule's threshold), filter

**Notification channel**:
An Organization-owned delivery endpoint: a webhook, Slack, Discord, or Telegram destination.
_Avoid_: receiver, destination, route

**Default destination**:
The Organization-wide set of Notification channels every alert delivers to unless its rule names Direct channels. Either one channel list for all alerts, or split by Severity with one list per tier.
_Avoid_: route, receiver, catch-all

**Severity split**:
The Default destination mode with one channel list per Severity tier. A tier with no channels is a delivery gap: those alerts are Undelivered.
_Avoid_: routing, escalation

**Direct channels**:
Notification channels attached to an Alert rule itself. When present, the Default destination is never consulted for that rule's alerts.
_Avoid_: explicit destination, direct destinations, inline channel

**Notification group**:
The batch a delivery target accumulates before one notification goes out, grouped by rule and Severity with a fixed wait and pacing interval. Distinct from Triage's per-rule grouping.
_Avoid_: batch, bucket

**Delivery**:
One notification sent to one Notification channel, succeeding or failing as a unit.
_Avoid_: send, dispatch

**Delivery pipeline**:
The whole chain a notifying transition travels: journaled event, targeting, grouping, and the Delivery itself. Reserved for this chain; the Triage stats strip is not a pipeline.
_Avoid_: pipeline (bare, ambiguous with CI)

**Undelivered**:
A Firing alert that nothing will deliver: it names no Direct channels and the Default destination has none for its Severity, or the Direct channels it names do not exist. The Triage board currently detects the first case only.
_Avoid_: unrouted, undeliverable, not delivered (prose, not the term)

**Silence**:
A time-bounded mute a person creates with Matchers. Notifications for matching alerts are Deferred while the window is open and go out late if the alert still fires when it ends. Cancelling a Silence closes its window early.
_Avoid_: mute (see Muted), snooze

**Active silence**:
A Silence whose window covers now. A Silence whose window has not opened yet is scheduled; one whose window has closed is expired, or cancelled if a person closed it early.
_Avoid_: in force, live, current

**Deferred**:
A notification withheld for now by a Silence and reconsidered later. It may still be delivered late. Recorded in history as a Hold, which the later delivery or Suppression closes.
_Avoid_: suppressed (a terminal decision), dropped

**Suppressed**:
The terminal decision that one notification will never be delivered, always recorded with its reason.
_Avoid_: deferred (may still deliver), muted (rule-level)

**Hold**:
The history row a Deferred notification leaves, naming the Silence that holds it. One per Silence that holds a chain. A hold with no later delivery or Suppression on the same chain is held right now.
_Avoid_: lock, freeze

**Journal**:
The authoritative record of every durable alerting decision, committed atomically with the decision it records. The source every Projection is repaired from.
_Avoid_: log, history (the queryable surface, not the record of authority)

**Projection**:
A best-effort queryable copy of journaled facts. Never authoritative, always repairable from the Journal.
_Avoid_: replica (implies authority), mirror

**Reconciliation**:
The periodic repair that diffs the Journal against a Projection and re-inserts what is missing.
_Avoid_: backfill, sync

### Agent integration

**Agent**:
An AI coding assistant (Claude Code, Cursor, Codex, and the like) that integrates with Everr through Skills or the MCP server. A first-class consumer of Everr alongside the human User and at the same level: it reads and acts on the same telemetry, neither above nor below the User. Not the Collector. An Agent is also the target a Skill is installed for.
_Avoid_: assistant, bot, provider

**Skill**:
A bundled set of instructions that teaches an Agent how and when to use Everr.
_Avoid_: plugin, extension

**MCP server**:
Everr's surface for Agents to query telemetry over the Model Context Protocol, exposing read-only SQL and identity as tools. An MCP client is just an Agent connected to this surface — the protocol counterpart to a Skill, which instead teaches an Agent to use the CLI.
_Avoid_: MCP endpoint, tool server, MCP client (an Agent, named by how it connects)

**Wrap**:
Running a command through `everr wrap` so its stdout, stderr, and exit code are captured as Logs.

### Authentication

**Device authorization**:
How the CLI and local browser UI sign in to Everr Cloud: Everr shows a short Device code, the User approves it in the browser, and the client becomes authenticated for an Organization.
_Avoid_: device flow, device sign-in, login

**Device code**:
The short, human-readable code a client shows during Device authorization for the User to confirm in the browser.
_Avoid_: user code, OTP, token
