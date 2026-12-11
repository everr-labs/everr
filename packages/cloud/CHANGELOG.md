# @everr/app-cloud

## 0.14.0

### Minor Changes

- b44e5d6: Account's and Organization's settings now have their dedicated sidebar, improving the navigation.
- e01e9fe: The GitHub integration page no longer offers importing past workflow history. Connected repositories keep sending new GitHub Actions runs as before.

### Patch Changes

- da92411: Active sessions in Security settings no longer fail to load when you signed in more than a day ago. Everr asks for your password in place (or Google, for accounts without one), then shows the list. In Everr Cloud, the analytics switch in Profile settings applies as soon as you change it, with no Save button.
- 08e519d: A record that has no route in `everr.route.pattern` when it's captured now gets one when it's sent, from the page it belongs to. You can start the `WebSDK` before your router exists, and the first page view of each visit still carries its route. A resolver that learns a page's pattern late (Inertia with `encryptHistory`, for example) now routes that page's page view too. Request spans captured before your resolver exists also get their page's route.

  A `beforeSend` hook doesn't see the route on these records, because it's added after the hook runs. Set `everr.route.pattern` to `null` in the hook to keep it off.

- 47685cc: The traces and errors lists load the next page again when you scroll to the end. Before, they stopped at the first 50 rows until you changed the time range or refreshed. On a screen taller than the loaded rows, the traces, errors and logs lists now keep loading pages until the list fills it.

  When loading more logs fails, the logs you already loaded stay on screen with a Retry banner above them, as on the traces and errors pages. Before, the error replaced the whole list. The Retry banner on the logs, traces, errors and metrics pages no longer shows the raw error text.

- Updated dependencies [da92411]
- Updated dependencies [d297365]
- Updated dependencies [08e519d]
- Updated dependencies [b44e5d6]
- Updated dependencies [35157e4]
- Updated dependencies [7c5e40a]
- Updated dependencies [736d1c0]
- Updated dependencies [e01e9fe]
- Updated dependencies [efc37b8]
- Updated dependencies [47685cc]
  - @everr/app@0.14.0
  - @everr/otel-web@0.14.0

## 0.13.0

### Minor Changes

- e707ab8: Watch the browser session recording of a trace or an error. The trace page shows a Session recording row above the flamegraph, and the error detail shows the player below the stack trace. The player starts 10 seconds before the trace or the error, and keeps playing through an auto-refresh while a recording is still growing. On the trace page a recording downloads only when you open its row. A download stops when you leave the page.

  The Traces and Errors lists have a With session recording switch in their filter rail. It keeps the traces and errors that a recording covers. A trace is kept when a recording covers any of its spans, even one that starts outside the time range, so every kept row opens a page that plays.

### Patch Changes

- d32312a: When you accept analytics cookies, the app now records your session with all text and inputs masked, and sends a Clip of it to the app's own telemetry when an error or a failed request happens. Without consent it records nothing. A self-hosted app sends this only when you configure its own browser telemetry.
- c88872a: Zooming a trace or profile flamegraph with a trackpad pinch or Ctrl and the scroll wheel no longer jumps back and forth between two zoom levels. Fast scrolling now zooms smoothly in one direction, and each zoom step draws faster.
- e6d521b: Times across the app now use one format: a 24-hour clock with zero-padded fields, such as `04:05:06` or `14:54`, with dates written as `Nov 10` (the year added when it is not the current one). This covers logs, traces, errors, chart axes and tooltips, the time range picker, alerts, cost analysis and settings. The format is the same whatever the browser's language, so times no longer mix a 24-hour hour with an AM/PM suffix or switch format from one page to the next. The repository duration and success rate charts also no longer label each day as the day before for viewers west of UTC.
- e02352b: TimeSeriesChart panels accept a `colors` map that pins a series to a fixed hex color by name, the same option BarChart and StatChart already have. Series it doesn't name keep their palette color. The Telemetry Usage dashboard uses it so each signal has the same color in "Usage by signal" and "Ingestion volume by signal".
- 893189f: The Telemetry Usage dashboard now counts profiles. Profiles get their own series in "Usage by signal" and "Ingestion volume by signal", and their volume is included in the usage summary and the cumulative chart.
- Updated dependencies [33957f0]
- Updated dependencies [d32312a]
- Updated dependencies [de18796]
- Updated dependencies [132ea8f]
- Updated dependencies [81118df]
- Updated dependencies [dfa70b2]
- Updated dependencies [c88872a]
- Updated dependencies [e6d521b]
- Updated dependencies [1b11f46]
- Updated dependencies [b075a38]
- Updated dependencies [fa5db1d]
- Updated dependencies [2fb728b]
- Updated dependencies [613692f]
- Updated dependencies [69afc01]
- Updated dependencies [7de8f6d]
- Updated dependencies [f7c6638]
- Updated dependencies [94fc719]
- Updated dependencies [156b94e]
- Updated dependencies [d7a87ee]
- Updated dependencies [e707ab8]
- Updated dependencies [e02352b]
  - @everr/app@0.13.0

## 0.12.0

### Patch Changes

- 429aa0f: Changing a filter, an aggregation, a dashboard variable, or the time range now starts loading the new data right away. Moving between pages also waits on fewer requests, because Everr no longer checks your session, workspace, and access again on every click.

  If your session ends while a page is open (you sign out in another tab, it expires, or it is revoked), the next request now takes you to sign-in right away, and back to the same page after you sign in, instead of failing after several retries. If you lose access to the active workspace, you are sent to choose another one, and if you lose the Owner or Admin role, admin pages show that you are not authorized. When you sign out, sign in again, or switch organization in another tab or window, an open page follows the change on its next request or when you come back to it, and never shows or changes the previous organization's data. A promotion to Owner or Admin, or a restored subscription, takes effect on the next page you open, without a reload.

  When an organization's Pro subscription is suspended, only billing stays available until it is restored: Everr pages, the CLI, `everr apply`, connecting GitHub, the live event stream, and the MCP `query` tool answer that the organization is suspended. An open page now moves to the suspended subscription page on its next request, instead of only on the next navigation.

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

- Updated dependencies [f18d2f9]
- Updated dependencies [f1c87ff]
- Updated dependencies [2433592]
- Updated dependencies [429aa0f]
- Updated dependencies [a05bb7d]
- Updated dependencies [13b4f0d]
- Updated dependencies [a71a366]
- Updated dependencies [45eb6fb]
- Updated dependencies [ea3c434]
- Updated dependencies [429aa0f]
- Updated dependencies [8cccd01]
- Updated dependencies [36fbc99]
- Updated dependencies [04315d5]
- Updated dependencies [dcfa61c]
- Updated dependencies [a7c27db]
- Updated dependencies [0ef2b13]
- Updated dependencies [6e37afb]
- Updated dependencies [0dca9db]
- Updated dependencies [5b7e96a]
- Updated dependencies [adfca0c]
  - @everr/app@0.12.0

## 0.11.0

### Patch Changes

- Updated dependencies [33fe03c]
  - @everr/app@0.11.0
