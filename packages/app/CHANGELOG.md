# @everr/app

## 0.14.0

### Minor Changes

- b8666a2: Pages you have opened before now show their last results as soon as they load, then update when the current data arrives. This covers the dashboard and runbook lists, the metrics catalog, the totals, histograms and filters of the Logs page, and the filters of the Traces page. Dashboards and runbooks themselves, their panels and variables, metric charts and profiles are not kept in your browser. A result is kept for 30 days, until you sign out, or until loading it again fails, and it survives Everr releases: only a result that a release made incompatible is dropped and fetched again. If something you saw before is gone or no longer yours to see, Everr stops showing it from then on.
- b44e5d6: Account's and Organization's settings now have their dedicated sidebar, improving the navigation.
- e01e9fe: The GitHub integration page no longer offers importing past workflow history. Connected repositories keep sending new GitHub Actions runs as before.
- 0d68a33: CI pages now show where runs fail, track each job over time, and look like the other Explore pages. They only state what GitHub reports; they don't guess at causes.

  - The Runs page is now the CI/CD page, at `/cicd`, in the sidebar's new Software Delivery section. Run and workflow pages moved under it too (`/cicd/runs/...`, `/cicd/workflows/...`), so links saved to the old addresses no longer open. It shows CI across all repositories instead of a list of individual runs. Every level, from all of CI to a workflow, a job and its steps, has the same layout: six numbers (success rate on the default branch, re-runs (the share of runs started again with GitHub's Re-run), p95 duration, runner minutes, estimated cost, and failed minutes, the runner minutes of jobs that failed or were cancelled) with their trend and change from the previous period; a Needs attention list (workflows failing on the default branch, numbers that got worse, and flaky jobs, which failed and passed on the same commit), showing the three most urgent with Show more for the rest; then the level below with the same numbers, sortable by any of them, 50 rows at a time with Show more for the rest. Click a row to go one level down. Individual runs are listed on each workflow's new Runs tab, filterable by result and branch, with a link to the step each failed run failed at, and runs can still be found by number with ⌘K.
  - A run's page opens on a summary. For a failed run, it shows the step each job failed at and the last lines that step printed, with their colors and error and warning lines marked as in the step log. It also compares the failure with the workflow's recent runs on the repository's default branch: a new failure (with a link to the commits since the last passing run), a job that was already failing (with the run where it started), or one that fails on and off. Only earlier failures at the same step count as the same failure, and other attempts of the same run are not counted as earlier runs. For other runs, it compares the run time with the usual one and names the jobs that ran or waited for a runner much longer than usual. Runs collected before this release have no comparison, because the default branch wasn't recorded for them. The summary lists every job against its recent runs, with its peak CPU, memory and disk use as a share of the runner for jobs that run the Everr action, and shows the run's timeline. A bar under the header switches between the summary and each job; a job shows its steps beside the selected step's log, starting on the step it failed at. Step logs show each line's time and mark error and warning lines like the Logs page does, and an Open in Logs button opens the step's lines in the Logs page for searching.
  - A workflow's page also has its runs over time and its runs (filterable by result and branch), its failures grouped by job and failing step, its jobs' runner types and sizes with how much CPU, memory and disk the typical and the busiest run used (for jobs that run the Everr action), and its job timeline, which offers a Retry button when it fails to load. It now sits under CI/CD.
  - Each job has its own page with its numbers, its steps with the same numbers, its runs over time, its latest runs with the step each failed one failed at, and its failures grouped by failing step.
  - The Cost analysis page is gone: estimated cost is now one of the numbers on every CI level, from all of CI down to a step, with its trend and change, and you can sort workflows, jobs and steps by it. It counts each job rounded up to a whole minute, as GitHub bills it, at GitHub's list price for runners asked for by GitHub's own labels (such as `ubuntu-latest` or `macos-15`), and self-hosted runners as $0. Other runners, such as larger runners your organization names or other providers' runners, no longer get a guessed price: they are left out, and the cost shows a + and how many runner minutes it left out, or "unpriced" when no runner has a known price. The change in cost from the previous period is only shown when every runner in both periods has a known price. The runner type each job runs on is on the workflow's Resources tab.
  - The Trace tab is replaced by a Trace button that opens the run's full trace in Explore.
  - A step that GitHub reported twice no longer appears twice in a job's step list, and p95 durations are now exact on busy workflows instead of estimated from a sample.

- ec2c6ce: The CI Runs pages now list only finished workflow runs. Queued and in-progress runs no longer appear, and a run's page opens once the run has finished.

  Runs are now placed in time by when they started: the time shown on each run, the time range filter, the sort order and the volume chart all use the run's start time.

### Patch Changes

- da92411: Active sessions in Security settings no longer fail to load when you signed in more than a day ago. Everr asks for your password in place (or Google, for accounts without one), then shows the list. In Everr Cloud, the analytics switch in Profile settings applies as soon as you change it, with no Save button.
- 3b2199b: An alert rule's detail panel now shows when the rule last ran and, separately, when it last breached. "Last evaluated" used to show the last time the rule matched its condition, so a rule that ran on schedule but had never breached read "Never". It now updates on every run, and the new "Last breached" row shows the last time a row matched the condition, or "Never" if none has.
- d297365: Documentation links in the app, such as those on the home page, the API keys page, the alerts and notification pages, the dashboards and runbooks setup pages, and the MCP connection settings, now open the matching page of the reorganized docs instead of a page that no longer exists.
- 0d68a33: Repository and workflow pages now show each CI run's actual result and duration, matching the Runs page. Before, a run whose last job was skipped could show as skipped even when it succeeded or failed, which also skewed success rates and branch statuses. Run durations are now the run's start-to-finish time, including the repository's Duration Trends chart, and in-progress runs no longer appear on these pages.
- 59c2cff: Connecting GitHub now includes a GitHub sign-in, which confirms that your GitHub account can access at least one repository in the installation. If you run Everr with your own GitHub App, set `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`, and add `<app URL>/api/github/install/callback` to the App's redirect URIs. Installations that are already connected keep working.
- 08e519d: A record that has no route in `everr.route.pattern` when it's captured now gets one when it's sent, from the page it belongs to. You can start the `WebSDK` before your router exists, and the first page view of each visit still carries its route. A resolver that learns a page's pattern late (Inertia with `encryptHistory`, for example) now routes that page's page view too. Request spans captured before your resolver exists also get their page's route.

  A `beforeSend` hook doesn't see the route on these records, because it's added after the hook runs. Set `everr.route.pattern` to `null` in the hook to keep it off.

- 175cae5: On the Metrics page, exponential histogram values near the largest number JavaScript can represent (about 1.8e308) now count toward percentiles. Before, the bucket holding them had an infinite bound, so the percentile lines skipped every interval where that bucket held the percentile. The heatmap now gives that bucket a finite bound too.
- 238b130: A re-run job's resource usage charts now show only that attempt's CPU, memory, disk and network use. Before, they also included the samples from the job's earlier attempts in the same run.
- 0d68a33: Run volume charts and job timelines now use the same green and red as the run status icons, and other results (such as skipped runs) show in a faint gray instead of blue.
- 226db86: The CI Runs pages no longer refresh on their own in the background. The runs list now refreshes only through the refresh picker, so it stays consistent with the rest of the app. To see updates on a run's details page, reload it.
- efc37b8: Self-hosted builds no longer include browser telemetry, so they no longer show the cookie consent banner or the Privacy preferences section on the Profile page. The `VITE_EVERR_PUBLIC_INGEST_KEY` and `VITE_EVERR_INGEST_ENDPOINT` build variables no longer have an effect on self-hosted builds. Everr Cloud is unchanged.
- 895e2ac: The app now rejects server function calls that come from another site or origin with `403 Forbidden`, which closes off cross-site request forgery against signed-in users. Using the app in the browser is unaffected.
- 47685cc: The traces and errors lists load the next page again when you scroll to the end. Before, they stopped at the first 50 rows until you changed the time range or refreshed. On a screen taller than the loaded rows, the traces, errors and logs lists now keep loading pages until the list fills it.

  When loading more logs fails, the logs you already loaded stay on screen with a Retry banner above them, as on the traces and errors pages. Before, the error replaced the whole list. The Retry banner on the logs, traces, errors and metrics pages no longer shows the raw error text.

- Updated dependencies [08e519d]
- Updated dependencies [0b25413]
- Updated dependencies [35157e4]
- Updated dependencies [7c5e40a]
- Updated dependencies [736d1c0]
- Updated dependencies [01ea4f7]
  - @everr/otel-web@0.14.0
  - @everr/otel-profiler@0.14.0
  - @everr/tanstack-start-otel@0.14.0
  - @everr/otel-errors@0.14.0

## 0.13.0

### Minor Changes

- f7c6638: Everr now accepts OpenTelemetry profiles, and Explore has a new **Profiles** page, in Everr and in the local explorer opened by `everr local start`.

  - **Ingest:** send OTLP profiles to the same endpoint as your traces, logs and metrics. Profiles are kept for their own retention period.
  - **Flame graph:** shows where your services spend CPU time, wall time or memory, for every sample type they send. Hover or pin a function to highlight its frames, and right-click a frame for more actions.
  - **Top functions:** lists the functions with the most samples, with their callers and callees. The table follows the frame you zoom into.
  - **Compare:** compare the range against the previous period, a custom window or an earlier `service.version`, to see which functions got slower.
  - **Samples over time:** a histogram of samples, and drag across it to zoom. For Node.js services, event loop delay and GC time are charted alongside.
  - **Traces:** a trace with linked samples shows a Profiles link, and a span with samples gets a Profile tab.
  - **Filters:** Service and Environment carry over from the other Explore pages, and their menus now include services that send only profiles.

- 156b94e: Self-hosted ClickHouse now gets its databases and users from the deployment, not from the app. The Compose bundle creates them with `deploy/clickhouse-init.sh` each time ClickHouse starts, from the passwords in `.env`. It never changes the password of a user that already exists. If you run your own ClickHouse, create the `otel` and `app` databases and the `collector_rw`, `app_ro`, `app_admin` and `sql_api` users before you start the app; it grants their access on startup.

  The database and user names are now fixed: the app connects to `app` as `app_ro` and `app_admin`, and the SQL API uses `sql_api`. `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USERNAME`, `CLICKHOUSE_ADMIN_USERNAME`, `CLICKHOUSE_SQL_API_USERNAME` and `CLICKHOUSE_COLLECTOR_PASSWORD` are no longer read, so remove them from your environment.

- d7a87ee: Store browser session recordings on self-hosted installations in their own table, apart from logs. The SQL API can list them without the recording content (`Body`). A Clip is the Segments of one Stream with the same `clip_start_ms`, and the Segment that opens it carries its id and trigger. The app creates `app.recordings` on startup, and the collector routes the Segments that `@everr/otel-web` sends to it instead of `logs`. The trace view, the error detail, and `everr cloud recording show` read them as they do on Cloud. This release needs the new `deploy/collector.yaml` together with the new images. An old file keeps Segments in `logs`, and the new file fails to start on an older collector image (unknown component `routing`). Segments sent before the upgrade stay in `logs` and do not play.
- e707ab8: Watch the browser session recording of a trace or an error. The trace page shows a Session recording row above the flamegraph, and the error detail shows the player below the stack trace. The player starts 10 seconds before the trace or the error, and keeps playing through an auto-refresh while a recording is still growing. On the trace page a recording downloads only when you open its row. A download stops when you leave the page.

  The Traces and Errors lists have a With session recording switch in their filter rail. It keeps the traces and errors that a recording covers. A trace is kept when a recording covers any of its spans, even one that starts outside the time range, so every kept row opens a page that plays.

- e02352b: TimeSeriesChart panels accept a `colors` map that pins a series to a fixed hex color by name, the same option BarChart and StatChart already have. Series it doesn't name keep their palette color. The Telemetry Usage dashboard uses it so each signal has the same color in "Usage by signal" and "Ingestion volume by signal".

### Patch Changes

- 33957f0: Alert notifications are more reliable in these cases:

  - A firing alert no longer loses its page when a silence that holds it ends or is canceled at the moment it is reconsidered.
  - Canceling a silence now releases every alert it was holding right away, also one it started holding a moment before the cancel. Before, such an alert waited for the silence's original end.
  - An alert that was already announced no longer pages again when the only new alert in its group is silenced or dropped.
  - A recovery no longer pages for an alert whose firing page never went out, including one that found no channel to go to.
  - An alert that found no channel is no longer listed in a later notification once a channel exists again.
  - Deleting a rule while its alerts are being grouped no longer records two outcomes for the same alert in its history.
  - A silence that matches only recoveries (`status = resolved`) no longer lets an alert that already resolved page as firing.
  - An alert that already paged is no longer marked as suppressed in its history when a later silence matches it or its rule loses its channels.

- d32312a: When you accept analytics cookies, the app now records your session with all text and inputs masked, and sends a Clip of it to the app's own telemetry when an error or a failed request happens. Without consent it records nothing. A self-hosted app sends this only when you configure its own browser telemetry.
- de18796: Dense time-series charts now draw exactly as if every point were plotted at browser zoom levels and display scales that are not a whole number, such as 125% or 150%. Before, a spike or a step could be drawn up to one screen pixel off its real position, or a little short of its full height.
- 132ea8f: An Explore filter dropdown with no values to show yet starts loading them when you point at it or move focus to it, so the list is often ready when you open it.
- 81118df: Going back from a trace, an error or a metric to its list now returns you to the same scroll position, with the rows you had already loaded. The row you opened gets focus back and shows a focus ring, so you can find where you left off and carry on with the keyboard. List rows also show that focus ring when you move through them with the keyboard.
- dfa70b2: Pages respond faster. Opening a chart, a menu or a panel no longer makes the browser restyle the whole page, so expanding the chart above the profiles flamegraph no longer freezes the page for a moment.
- c88872a: Zooming a trace or profile flamegraph with a trackpad pinch or Ctrl and the scroll wheel no longer jumps back and forth between two zoom levels. Fast scrolling now zooms smoothly in one direction, and each zoom step draws faster.
- e6d521b: Times across the app now use one format: a 24-hour clock with zero-padded fields, such as `04:05:06` or `14:54`, with dates written as `Nov 10` (the year added when it is not the current one). This covers logs, traces, errors, chart axes and tooltips, the time range picker, alerts, cost analysis and settings. The format is the same whatever the browser's language, so times no longer mix a 24-hour hour with an AM/PM suffix or switch format from one page to the next. The repository duration and success rate charts also no longer label each day as the day before for viewers west of UTC.
- 1b11f46: Dashboard and runbook panels load their data faster. A panel's query result now reaches the browser in a response about 3 times smaller, and the server prepares it in about half the time for large results.
- b075a38: Auto-refresh on dashboards and Explore pages now pauses while the browser tab is in the background, so a tab you aren't looking at no longer keeps running queries. When you come back, the page refreshes once if at least one refresh interval has passed. With auto-refresh off, the page doesn't refresh when you come back.
- fa5db1d: The dashboards list, the runbooks list, the rule picker of the Silence dialog, the built-in dashboards that need data, and the Service, Environment and attribute filters in Explore now show the last values they loaded right away, instead of waiting for a request. This holds after a page reload and in a new tab. Each list then always loads the latest values and updates when they arrive. Opening the dashboards or runbooks index still goes to an entry that exists now, not one from the kept list. When you change the time range, the Explore filters keep the previous list until the new one loads. The values are kept in your browser for each user and organization, for up to 7 days or until the next release, and are removed when you log out, when your session ends, or when you delete your account, in every open tab.
- 2fb728b: The new PHP Runtime dashboard shows how much CPU your PHP workers use, where PHP memory peaks approach their configured limit, and how those peaks line up with HTTP traffic, OPcache capacity, and garbage collection time and frequency.
- 613692f: The app's JavaScript and CSS files are now served compressed with brotli or gzip, prepared once when the app is built. Browsers download about a quarter of the bytes on a first visit, and self-hosted installations get this without configuring compression in their reverse proxy.
- 69afc01: Profiles no longer link frames from installed dependencies, framework build output (Nitro, Next.js, SvelteKit, Vercel) or bundler virtual modules to GitHub, where those files don't exist. Frames from a module id with a query, such as a server function, now link to their source file.
- 7de8f6d: Profiles are easier to read:

  - CPU flame graphs hide `(idle)` by default. It holds the CPU from samples taken while the JavaScript thread was idle: short tasks and event loop work that finished between samples, which no stack explains. Turn on "Include idle" in the filters to see it.
  - Hovering the runtime frames `Non JS threads activity`, `Garbage Collection` and `(idle)` explains what they measure, including why CPU time can exceed wall time.
  - The samples histogram and the flame graph header name the sample type without its stored unit, such as "wall" instead of "wall (nanoseconds)", since every value shows its own unit, such as 12 ms. The histogram also counts `inuse_objects` in objects, not samples.
  - Frames from the app's own server code now resolve to their TypeScript files, so their source links work.

- 94fc719: Public browser keys now support wildcard origins such as `*.example.com` for one level of HTTPS subdomains. Use **Edit origins** in API key settings to update an existing key's allowlist and keep using the same key.
- Updated dependencies [0693e57]
- Updated dependencies [f7c6638]
- Updated dependencies [0cad609]
  - @everr/otel-profiler@0.13.0
  - @everr/otel-web@0.13.0
  - @everr/otel-errors@0.13.0
  - @everr/tanstack-start-otel@0.13.0

## 0.12.0

### Minor Changes

- 2433592: Public keys can now be copied again after creation: each row in the **Public keys** section of the API keys page has a **Copy key** button, and clicking the key's prefix shows the full key. A key with more than two allowed origins now lists them all when you click its **+N**. Public keys created before this release can't be shown again, because only a hash of them was stored. To get a copyable one, create a new public key and replace the old one in your frontend config. Secret keys are still shown only once.

  API keys can no longer be created or changed through the raw `/api/auth/api-key/create` and `/api/auth/api-key/update` endpoints. Use the API keys page, which validates a public key's allowed origins.

- 8cccd01: Heatmap panels have a new `xColumn` option. When it's set, the x-axis shows that column's values as categories instead of time, so a panel can show a grid like hour of day × weekday or region × tier without a time column. Numeric values, like hours, sort from smallest to largest left to right. Other values keep the order your query returns them in. These panels don't support drag-to-zoom, and the tooltip shows the x label. Heatmaps without `xColumn` work as before.
- 04315d5: Explore has a new **Metrics** page, in Everr and in the local explorer opened by `everr local start`. In Everr it's listed first in the Explore sidebar, followed by Logs, Traces and Errors.

  - **Catalog:** lists every metric your services send in the time range, with its type, unit, data point count and when it last reported. Search by name or filter by type.
  - **Charts:** open a metric to chart it.
    - Gauges show avg, min, max or sum.
    - Counters show a per-second rate or the increase per interval, and cumulative counters stay correct across process restarts.
    - UpDownCounters show the sum across series.
    - Histograms show p50, p95 or p99 (worked out from bucket counts), the average or the observation rate, plus a heatmap of observations per bucket over time.
    - Exponential histograms chart the same way as histograms, and stay exact when an SDK changes their scale.
    - Summaries chart the quantiles your SDK reports, the average and the rate. An SDK computes a summary's quantiles per instance, so a line that covers several instances shows the highest of them. Group by instance to see each one.
  - **Mixed bucket bounds:** when the series in one line report different bucket bounds, for example two services on different SDK versions, they're combined on one set of bounds. A note says whether the percentiles are exact or estimated.
  - **Exemplars:** when your SDK records exemplars, the chart marks the slowest sampled request in each interval with a diamond. Click one to open its trace or its logs.
  - **Resolution:** a chart is never finer than how often the metric is exported, so a metric sent every 15 minutes draws a line rather than scattered points. The header shows the chart's resolution.
  - **Several queries:** add up to three more metrics to the same chart, each with its own aggregation, grouping and filters. Hide any of them without losing its setup, or click a metric's name to switch it to another.
  - **Reloading:** a chart stays on screen while it reloads, and dims if the reload takes more than a moment. A query you didn't change keeps its data, so adding a copy of a query or editing one of several doesn't reload the others. Their latest interval can hold slightly less data than the query you changed, and refreshing brings every query up to date.
  - **Grouping and zoom:** group the chart by up to three attributes, filter by attribute values, and drag across the chart to zoom. As on dashboards, each zoom adds a history entry, so Back returns to the previous range.
  - **Filters:** Service and Environment carry over from the other Explore pages. Their menus on every Explore page now include services and environments that send only metrics.

- 0dca9db: Panel colors you set in dashboards and runbooks must now be opaque hex colors such as `#fff` or `#22c55e`, so text drawn on a colored fill always gets a readable foreground. This covers StatChart and GaugeChart `thresholds.defaultColor` and `thresholds.steps[].color`, and the `colors` map of StatChart, BarChart, StateTimeline, and StatusHistory. `everr apply` rejects resources that use named colors, `rgb()`, `hsl()`, CSS variables, or hex with alpha (`#22c55e80`) in these fields. A saved panel that still uses one of these colors renders without that option (no thresholds, or the default palette) and shows a warning until you reapply it with hex colors.

### Patch Changes

- f18d2f9: The self-hosted app's own server and browser telemetry now reports the release version as `service.version`. Before, the server left it out and the browser reported `0.0.0-dev`. Set `SERVICE_VERSION` at runtime to override the server value.
- f1c87ff: CLI commands that use a saved session, such as `everr cloud query`, `everr cloud status` and `everr resources`, now report "Session expired. Run `everr cloud login` to re-authenticate." when the session is missing, revoked or expired, instead of failing with `500 Internal Server Error`. When the session has no active organization, or the user is no longer a member of it, the server now answers `403 Forbidden` with the reason instead of a 500.
- 429aa0f: Dashboard panels now agree on the current time: every panel on a dashboard reads the time range at the same moment, including panels that load as you scroll and panels that re-run when you change a variable. Refreshing, or changing the time range, moves them all to the new time together.

  Time series, heatmap, state timeline and status history panels also start their range on a whole interval, so the first point covers a full interval instead of reading low at the left edge. The chart still ends at the current time. Stat panels and their sparklines, tables and other totals keep the exact time range.

- a05bb7d: A relative time range that ends before it starts, such as "today until 5 hours ago" opened before 05:00, no longer sends queries or shows errors on the Explore pages (Logs, Traces, Errors, Metrics), in Everr and in the local explorer, or on Runs in Everr.

  - The pages show their empty state.
  - The time range picker turns red, and its tooltip says the range ends before it starts.
  - In Everr, such a range is no longer swapped into a different one when you open a page. Two dates in the wrong order still are.

- 13b4f0d: A link whose time range starts and ends at the same fixed instant now opens with an empty range. It used to fail with "Too many redirects".
- a71a366: Opening an error from the Errors page now shows its detail as a full page, the same way traces and metrics open, instead of in a modal. The back button returns to the Errors list with your filters kept. This applies in Everr and in the local explorer.

  Rows in the Errors list are now the same height as rows in the Traces list. The Trend column is now a heatmap strip: every row has the same time cells, lined up in columns down the list, and a busier interval is a stronger shade on one scale shared by all rows, so you can spot errors that started in the same window.

- 45eb6fb: Zooming by dragging across a chart now works the same on dashboards, on the Logs page and on Runs. Logs changes in Everr and in the local explorer.

  - A click no longer zooms, and neither does a press that moves only up or down. A drag must select at least one second.
  - On Logs and Runs, each zoom adds a history entry, so Back returns to the previous range. It used to replace it.
  - The selection looks the same as on dashboards, and the mouse pointer stays the default arrow.
  - On a touch screen, tapping or sliding a finger sideways across the Logs and Runs volume charts shows the values under it, as on dashboard charts. Vertical swipes still scroll the page.

- ea3c434: Explore and chart fixes:

  - **Auto-refresh in Everr:** Logs, Traces and Errors now fetch their data once per interval instead of twice.
  - **Local trace view:** a trace no longer refreshes on its own when you open it from a Traces page with auto-refresh on, as in Everr. Reopen it or reload the page to see spans that arrived later.
  - **Filter focus:** clearing a Service or Environment filter with the keyboard now leaves focus on the filter, so the next Tab continues from there instead of from the top of the page.
  - **Isolated points in Everr:** line and area charts, including dashboard time series panels and the repository and run charts, now draw a dot for a point with no data on either side. Such a point used to be invisible, so a series that reported once in the range looked empty.

- 429aa0f: Changing a filter, an aggregation, a dashboard variable, or the time range now starts loading the new data right away. Moving between pages also waits on fewer requests, because Everr no longer checks your session, workspace, and access again on every click.

  If your session ends while a page is open (you sign out in another tab, it expires, or it is revoked), the next request now takes you to sign-in right away, and back to the same page after you sign in, instead of failing after several retries. If you lose access to the active workspace, you are sent to choose another one, and if you lose the Owner or Admin role, admin pages show that you are not authorized. When you sign out, sign in again, or switch organization in another tab or window, an open page follows the change on its next request or when you come back to it, and never shows or changes the previous organization's data. A promotion to Owner or Admin, or a restored subscription, takes effect on the next page you open, without a reload.

  When an organization's Pro subscription is suspended, only billing stays available until it is restored: Everr pages, the CLI, `everr apply`, connecting GitHub, the live event stream, and the MCP `query` tool answer that the organization is suspended. An open page now moves to the suspended subscription page on its next request, instead of only on the next navigation.

- 36fbc99: Heatmap panels with `xColumn` now keep a column and row for every row your query returns, even when its value is empty. An empty value draws as an empty cell instead of removing that x value or bucket from the axes. To keep the same layout on every time range, such as all 7 weekdays × 24 hours, return the full grid with `NULL` where nothing reported.
- dcfa61c: On the Metrics page, hovering a series in the table under the chart highlights its line in the chart and dims the others. This works in Everr and in the local explorer.

  Chart lines are now 1px wide. Dashboard time series panels default to a `lineWidth` of `1` instead of `1.5`; a panel that sets `lineWidth` keeps its value.

- a7c27db: Opening a link to a dashboard, runbook or other resource that doesn't exist now shows the not-found page right away, instead of after about 7 seconds.
- 0ef2b13: `everr apply` with a logged-in session and the live event stream now check that you are still a member of your active organization. If you were removed from it, they answer `403 Forbidden` instead of acting on that organization.
- 6e37afb: The refresh button now reloads only the page's data: dashboard panels, charts, Explore results, runs and alerts. It no longer refetches the session, settings, dashboard and runbook definitions or filter value lists, so auto-refresh sends fewer requests. Those still update on their own, for example when you return to the tab. The one exception is the dashboard you have open: reload the page to see changes you just applied to it.

  The button also spins only while that data loads, whether a refresh, a time range change or opening the page started the load. It used to spin for every request in flight.

- 5b7e96a: Pages no longer jump around while they load.

  - Moving between pages keeps the current page on screen, with a thin progress bar at the top, until the next one is ready, instead of a full-page spinner. The breadcrumb names the page you are going to right away, including a dashboard's or runbook's name when you open it from its list.
  - Loading placeholders now match what replaces them: the Logs, Traces and Errors lists, the alerting rules list and rule detail, dashboard and runbook lists, the trace viewer, the Metrics catalog and the filter pickers keep their columns, row heights and headers when the data arrives.
  - Changing a filter or the time range keeps the current results on screen, dimmed, until the new ones arrive, on the Explore pages, alerting pages and error details, instead of clearing them to a placeholder.
  - Navigating between pages is faster: the app no longer redraws its sidebar and top bar several times on every navigation.
  - Home shows your dashboard straight away instead of a placeholder while it checks your setup.
  - Settings pages (account, members, API keys, GitHub) load their data with the page instead of after it.
  - Dialogs and side panels (new channel, edit delivery, new silence, change role, alert and log details on small screens) now animate out when closed instead of vanishing.
  - In Safari, the separators in the Metrics list and series table are no longer brighter than in the other lists.
  - Log and trace timestamps no longer wrap onto two lines in Safari, and the log severity counts stay blank instead of showing "—" until they load.

- adfca0c: Calendar time ranges such as "Today", "Yesterday", "This week" and "This month so far" now cover your local day, week or month on every page: Logs, Runs, dashboards, workflows, repositories, cost analysis and alerting. They used to cover the UTC day on these pages, so outside UTC+0 the results didn't match the dates shown in the time picker. The Service, Environment and attribute filter lists follow the same window. Relative ranges such as "Last 1 hour" now use your device's clock on every page, as Traces and Errors already did.

  Bars in the Logs and Runs volume histograms and the cost analysis Actions usage chart now start at your local midnight and on your local hour, instead of at UTC boundaries, and the Actions usage chart labels them in your time zone.

- Updated dependencies [fe4c28d]
- Updated dependencies [2aef930]
  - @everr/otel-web@0.12.0
  - @everr/otel-errors@0.12.0
  - @everr/tanstack-start-otel@0.12.0

## 0.11.0

### Patch Changes

- 33fe03c: Self-hosted Everr is now published to the GitHub Container Registry as `ghcr.io/everr-labs/everr-app` and `ghcr.io/everr-labs/everr-collector`. ClickHouse runs the stock `clickhouse/clickhouse-server` image, and the app applies its schema on startup. The Compose bundle in `deploy/` pulls these images, pinned to the release. Everr's CLI, libraries, and apps now share one version.
- Updated dependencies [38a0459]
  - @everr/otel-web@0.11.0
  - @everr/otel-errors@0.11.0
  - @everr/tanstack-start-otel@0.11.0
