# Browser Events From @everr/otel-web

Use this rule when investigating web-app behavior: page views, clicks, web vitals, frontend errors, browser-issued requests, or session recordings. It catalogs everything the `@everr/otel-web` SDK emits so you can filter by real names instead of guessing.

## Where Browser Data Lands

- Everything except requests is a **log record** in `logs` with the event name in the `EventName` column. A log emitted during `startActiveSpan`, until `end()`, carries that span's `TraceId`, `SpanId`, and `TraceFlags`. Clicks, submits, and web vitals use the time of the event, so they join only a span that was already active then. Any log joins whichever span is active, including a span from another interaction.
- Browser `fetch` and XHR requests are **CLIENT spans** in `traces`. Slow interactions and custom segments from the exported `tracer` are **INTERNAL spans**.
- With `profiling()`, JS profiles of slow interactions or of the spans the app names are rows in `profiles` (see below).
- Every record (logs and spans) carries the context envelope in its attributes map, so any signal can slice by page and join by session.

## The Context Envelope (on every record)

| Attribute              | Meaning                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `session.id`           | Rotates after 30 idle minutes; groups one visit. Anonymized: in memory only, ends with the page |
| `everr.visitor.id`     | Stable per browser (localStorage); groups return visits. Absent while anonymized                |
| `everr.page_view.id`   | Joins any record to the pageview it happened on                                                 |
| `url.full`, `url.path` | The page the record happened on                                                                 |
| `everr.route.pattern`  | Low-cardinality route, e.g. `/posts/{id}`; group by this, not `url.path`                        |
| `everr.referrer.url`   | The page's referrer                                                                             |
| `user.id`, `user.*`    | Set by `identify()`; flat traits like `user.plan`. Absent while anonymized                      |
| ambient `everr.*` keys | Set by the host app via `setAttributes()`                                                       |

## Resource Attributes (in `ResourceAttributes`)

`service.name`, `service.version`, `service.namespace` (= `everr`), `service.instance.id`, `deployment.environment.name`, `telemetry.distro.name` (= `@everr/otel-web`, the reliable "this came from a browser" filter), `telemetry.distro.version`, `user_agent.original`, `browser.language`, `everr.screen.width`/`height`, `everr.timezone`, `everr.landing.url`, `everr.landing.path`, and `everr.utm.source`/`medium`/`campaign`/`term`/`content` (only the params present on the landing query string; organic traffic carries none).

## Log Events (`EventName` column)

| EventName                          | Meaning                                                                            | Key attributes                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `everr.browser.page_view`          | One per hard navigation and per SPA navigation                                     | `everr.navigation.type` (`initial` or `history_change`) |
| `everr.browser.page_leave`         | One per pageview, on navigation away or hide                                       | `everr.page_view.duration` (ms)                         |
| `everr.browser.interaction.click`  | Autocaptured click                                                                 | element attrs                                           |
| `everr.browser.interaction.submit` | Form submit, targeted at the submit button                                         | element attrs                                           |
| `browser.web_vital`                | One per metric (lcp, cls, ttfb, inp) per navigation                                | see below                                               |
| `exception`                        | Frontend error (unhandled, unhandled rejection, React boundary, or manual capture) | see below                                               |

Element attributes, shared by everything that names a DOM element: `everr.element.selector` (stable CSS path, the one spelling across all signals: nearest `#id` anchor, then per step a naming attribute (`aria-label`, `type`, `name`, `title`, `alt`) and digit-free classes on the tag, positional `:nth-of-type` only as a last resort), `everr.element.tag`, `everr.element.href`, `everr.viewport.width`/`height`. The SDK never captures element text or input values.

### Web vitals

Semconv names stay bare: `browser.web_vital.name` (`lcp`, `cls`, `ttfb`, `inp`), `browser.web_vital.value` (ms, except cls which is unitless), `browser.web_vital.delta` (always equal to value: one record per metric per navigation), `browser.web_vital.id`. Everr additions on every vital: `everr.browser.web_vital.rating` (`good`, `needs-improvement`, `poor`) and `everr.browser.web_vital.navigation_type`.

Attribution for LCP, CLS, and TTFB rides under `everr.browser.web_vital.<metric>.*`:

| Metric | Attribution attributes (`everr.browser.web_vital.<metric>.` prefix)                                                                                                   |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lcp`  | `target` (element selector), `url` (resource url), `time_to_first_byte`, `resource_load_delay`, `resource_load_duration`, `element_render_delay`                      |
| `cls`  | `largest_shift_target` (element selector), `largest_shift_time`, `largest_shift_value`, `load_state` (`loading`, `dom-interactive`, `dom-content-loaded`, `complete`) |
| `ttfb` | `waiting_duration`, `cache_duration`, `dns_duration`, `connection_duration`, `request_duration`                                                                       |

The INP vital does not use that prefix. It carries the same attribution as the `slow_interaction` span, under the same names: `everr.browser.interaction.*` (`name`, `type`, phases, `total_*` breakdown, `script.*`) plus element attrs. `everr.browser.interaction.id` joins the vital to the `slow_interaction` span that counted its interaction, or to the span of its paint when no span counted it. INP stays document-wide between bfcache restores, and the vital and its `slow_interaction` span carry the page view where the input happened.

### Exceptions

`exception.type`, `exception.message`, `exception.stacktrace`, `everr.error.mechanism` (`onerror`, `unhandledrejection`, `react`; a manual `captureError` record carries no mechanism), `everr.react.component_stack` (React boundaries only). These are error logs (`SeverityNumber >= 17`), so the fingerprint grouping in SKILL.md applies to them unchanged.

### Recording Segments

Only with `recording()` from `@everr/otel-web/recording`. A page's buffer (the Stream) is sent as `everr.browser.recording.segment` logs, each event at most once, while a Clip needs it. The `Body` is a JSON array of rrweb events that is already masked. A Segment holds at most 950 KB and never spans two full snapshots, and its `Timestamp` is that of its first event. A Clip is a time range of the Stream. Clips that overlap form a run, and `everr.recording.clip.start` is the start of the run so far: group a Stream's Segments by it to list the Clips. A Clip that opens inside a run and reaches back further moves the start earlier for the Segments sent after it, so such a run is two recordings that overlap, and the Segments that hold the Meta event and the full snapshot can carry an earlier `everr.recording.clip.start` than the Segments sent before them. Never select the Segments of a recording with `clip.start = X`: that read can miss the full snapshot and replay blank. Select by `everr.recording.stream.id` and `Timestamp`, as in the query below. Each Segment says that the Stream is complete from `everr.recording.clip.start` through `everr.recording.segment.end`, and the first Segment of the range starts with a Meta event and a full snapshot. The opening Segment of a Clip carries its id. Two Clips can share Segments, also ones sent before the opening Segment of the later Clip. The close of a Clip always sends a Segment, an empty one (`[]`) when nothing changed, so the range reaches the close time. A page unload sends nothing, so the last seconds before an unload can be missing. Order the events by their timestamps. The index is the send order: it joins the pieces of one event and shows gaps, and a Clip from the buffer can send older events after newer ones. A gap in the index is a request that was lost or dropped at page exit. `clearIdentity()` ends the Stream and starts a new one: a new `everr.recording.stream.id`, index 0, a full snapshot, and the Session of its first Clip. A Clip that was open at the call sends nothing more.

| Attribute                       | Meaning                                                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `everr.recording.stream.id`     | Random id per Stream; on every record of the page while it buffers                                                                                                                                                      |
| `everr.recording.segment.index` | Int from 0 per Stream                                                                                                                                                                                                   |
| `everr.recording.segment.end`   | Unix milliseconds when the Segment was built: every event of the Stream from `everr.recording.clip.start` up to that time is in a Segment with this index or a lower one                                                |
| `everr.recording.clip.start`    | Unix milliseconds of the start of the run of overlapping Clips: the earliest start of the Clips opened since no Clip was last open. It moves earlier when a later Clip of the run reaches further back, and never later |
| `session.id`                    | The Session at page load, or of the Stream's first Clip, not a fresh read                                                                                                                                               |

Each Clip opens with exactly one Segment, the first one built after it opened. A Clip that starts at the call takes a full snapshot first, so its opening Segment leaves at the call. When nothing is unsent, the opening Segment has the body `[]` and the time of the call. Two Clips never share an opening Segment. It carries three more attributes:

| Attribute                        | Meaning                                                                 |
| -------------------------------- | ----------------------------------------------------------------------- |
| `everr.recording.clip.id`        | Random id of the Clip                                                   |
| `everr.recording.trigger`        | `error`, `network` for a 5xx or a request with no response, or `manual` |
| `everr.recording.clip.truncated` | `true` only when the buffer did not reach back to the requested start   |

An event larger than one Segment, in practice a full snapshot with big text or inline images, goes in pieces: consecutive Segments whose `Body` is a slice of that one event's JSON text, not an array. Each piece is cut between characters and holds at most 950 KB of UTF-8, and it carries three more attributes:

| Attribute                      | Meaning                                                        |
| ------------------------------ | -------------------------------------------------------------- |
| `everr.recording.event.index`  | The `everr.recording.segment.index` of the event's first piece |
| `everr.recording.event.piece`  | Int from 0: the place of this piece in the event               |
| `everr.recording.event.pieces` | The count of pieces of the event                               |

A remote installation stores Segments in `app.recordings`, outside `logs`. The SQL API reads every column of it except `Body` (`SELECT *` is refused): the columns `stream_id`, `segment_index`, `segment_end_ms`, `clip_start_ms`, `clip_id`, `trigger`, and `truncated` hold the attributes above, and Find Clips in `rules/recordings.md` reads them. `everr cloud recording show` reads the page at a moment from the Segments: it handles Piece layout, time order, and shared Segments, and marks the page `coverage incomplete` when a Segment is lost.

To read the Segments of one recording, select by stream and time from the start of the run through the moment you need (`end_ms` of Find Clips in `rules/recordings.md`, or the moment itself), as `everr cloud recording show` does. Do not filter on `clip_start_ms`. `Body` is not readable through the SQL API, so this lists the rows and their sizes:

```sql
SELECT segment_index, toUnixTimestamp64Milli(Timestamp) AS at_ms, clip_start_ms, segment_end_ms, length(Body) AS body_bytes
FROM recordings
WHERE stream_id = '<stream_id>'
  AND Timestamp >= fromUnixTimestamp64Milli(<start_ms>)
  AND Timestamp <= fromUnixTimestamp64Milli(<end_ms>)
ORDER BY segment_index
```

Segments carry the rest of the context envelope, but no `TraceId` or `SpanId`: join a Clip to other signals by `session.id`, `everr.recording.stream.id`, and time. Inside the body, rrweb custom events (type 5) mark gaps in the recording by `data.tag`:

| Tag                      | Meaning                                                                        |
| ------------------------ | ------------------------------------------------------------------------------ |
| `everr.recording.pause`  | The app called `recorder.pause()`; nothing is recorded until the resume marker |
| `everr.recording.resume` | The app called `recorder.resume()`; a full snapshot follows                    |

## Spans (in `traces`)

| SpanName                                           | Meaning                                                                                                                                                                                                                                                                                                                              | Key attributes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application-defined name (e.g. `prepare checkout`) | Manual segment from `tracer.startSpan()` or `tracer.startActiveSpan()`. The latter stays active until `end()` in the browser; custom and built-in spans started during that time join the most recently active span's trace. Overlapping interactions share this stack, not isolated async contexts. `root: true` starts a new trace | Context envelope plus caller-supplied attributes (a scalar or an array). Prefer bounded names and `everr.*` for custom attributes. `setStatus({ code: 2 })` marks failure (`StatusCode = 'Error'`, message kept). `setStatus({ code: 1 })` marks OK and sticks. Links carry the linked span's trace id, span id, and trace flags                                                                                                                                                                                            |
| `<METHOD> <route>` (e.g. `GET /api/posts/{id}`)    | One per browser `fetch` or XHR; the server spans parent to it, so `TraceId` joins frontend to backend. Each request is its own trace root                                                                                                                                                                                            | HTTP client semconv: `http.request.method`, `http.response.status_code`, `url.full` (query-stripped request URL), `url.template`, `server.address`; 4xx/5xx set `StatusCode = 'Error'` with `error.type`                                                                                                                                                                                                                                                                                                                    |
| `slow_interaction`                                 | Event Timing entry over threshold, from the same observer as INP. One span per paint: slow interactions that end on the same paint share the span of the longest one                                                                                                                                                                 | `everr.browser.interaction.*`: `id`, `name` (event name, e.g. `click`), `count` (slow interactions that ended on this paint), `type` (`pointer` or `keyboard`), `input_delay`, `processing_duration`, `presentation_delay`, `total_script_duration`, `total_style_and_layout_duration`, `total_paint_duration`, `total_unattributed_duration`, `script.source_url`, `script.function_name`, `script.invoker_type`, `script.duration` (the longest script; script and total attrs need Chrome 123+ LoAF); plus element attrs |

XHR spans start at `send()` and end on completion, timeout, network failure, or cancellation. Network failures set `error.type = NetworkError`; timeouts set `error.type = TimeoutError`. Explicit aborts and requests replaced by `open()` end without an error status. A missing HTTP response has no `http.response.status_code`. Shutdown detaches listeners and discards unfinished XHR observations without aborting application requests. Everr owns XHR trace propagation. Caller-supplied `traceparent` headers are not detected; setting one alongside `network()` causes XHR to append the SDK value, producing an invalid trace header.

## Profiles (in `profiles`)

`profiling()` (opt-in, Chromium with `Document-Policy: js-profiling` only) sends one wall-time profile per batch of ended profiled spans: `slow_interaction` by default, or the names in `profiling({ spans })`. Each row is one stack linked to one span: `TraceId` and `SpanId` equal the profiled span, so join on both. `SampleType = 'wall'`, `Period = 10000000` (10 ms in ns); `Values` holds the weight of each sample in ns (the time until the next sample, at most one period) and `TimestampsUnixNano` the sample times, all inside the span.

| Column          | Content                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------- |
| `FunctionNames` | Frame names, leaf first. Minified names as shipped; `(anonymous)` for an unnamed function |
| `FileNames`     | Script URL of each frame; empty for a browser built-in                                    |
| `LineNumbers`   | 1-based line of the function start                                                        |
| `Addresses`     | 1-based column of the function start. Use it with the line to resolve a minified frame    |

A one-frame stack `(program)` with an empty file is time inside the span outside main-thread JS (style, layout, paint, browser work, or work in a Web Worker: only the main thread is sampled). Profiles skip `beforeSend` and carry the resource attributes, but not the context envelope.

The profiler starts with the SDK, so a span that starts earlier (for example at navigation start) has no samples before SDK start. A sample inside two profiled spans links to the shorter span when both end in the same task. When they end apart, the sample is in the profile of each, so the same `TimestampsUnixNano` value can appear under two spans: dedupe on it before you sum time across spans.

## Example Queries

Web-vital p75 by route (one row per metric per route):

```sql
SELECT toString(LogAttributes.`everr.route.pattern`) AS route,
  toString(LogAttributes.`browser.web_vital.name`) AS vital,
  quantile(0.75)(toFloat64OrZero(toString(LogAttributes.`browser.web_vital.value`))) AS p75,
  count() AS samples
FROM logs
WHERE Timestamp > now() - INTERVAL 24 HOUR
  AND EventName = 'browser.web_vital'
GROUP BY route, vital
ORDER BY route, vital
LIMIT 50
```

Slow interactions by element, to find UI that stalls:

```sql
SELECT toString(SpanAttributes.`everr.route.pattern`) AS route,
  toString(SpanAttributes.`everr.element.selector`) AS selector,
  count() AS slow_interactions
FROM traces
WHERE Timestamp > now() - INTERVAL 24 HOUR
  AND SpanName = 'slow_interaction'
GROUP BY route, selector
ORDER BY slow_interactions DESC
LIMIT 20
```

Frontend error rate by page:

```sql
SELECT toString(LogAttributes.`everr.route.pattern`) AS route,
  countIf(EventName = 'exception') AS errors,
  countIf(EventName = 'everr.browser.page_view') AS views
FROM logs
WHERE Timestamp > now() - INTERVAL 24 HOUR
  AND EventName IN ('exception', 'everr.browser.page_view')
GROUP BY route
ORDER BY errors DESC
LIMIT 20
```

Recordings (Clips) of the last day: Find Clips in `rules/recordings.md`.

What one user session did, in order: events and requests interleaved, each with its stream id for `everr cloud recording show --stream <stream_id> --at <at_ms>` (`rules/recordings.md`). `detail` is the clicked element, the exception type, the vital and its rating, or a request's status; `ms` is a span's duration.

```sql
SELECT * FROM (
  SELECT Timestamp, toUnixTimestamp64Milli(Timestamp) AS at_ms,
    toString(LogAttributes.`everr.recording.stream.id`) AS stream_id,
    EventName AS what,
    multiIf(EventName = 'exception', toString(LogAttributes.`exception.type`),
      EventName = 'browser.web_vital', concat(toString(LogAttributes.`browser.web_vital.name`), ' ', toString(LogAttributes.`everr.browser.web_vital.rating`)),
      toString(LogAttributes.`everr.element.selector`)) AS detail,
    toString(LogAttributes.`url.path`) AS url,
    toUInt64(0) AS ms
  FROM logs
  WHERE Timestamp > now() - INTERVAL 24 HOUR
    AND toString(LogAttributes.`session.id`) = '<session-id>'
    AND EventName != 'everr.browser.recording.segment'
  UNION ALL
  SELECT Timestamp, toUnixTimestamp64Milli(Timestamp),
    toString(SpanAttributes.`everr.recording.stream.id`),
    SpanName,
    toString(SpanAttributes.`http.response.status_code`),
    toString(SpanAttributes.`url.full`),
    intDiv(Duration, 1000000)
  FROM traces
  WHERE Timestamp > now() - INTERVAL 24 HOUR
    AND toString(SpanAttributes.`session.id`) = '<session-id>'
)
ORDER BY Timestamp ASC
LIMIT 200
```
