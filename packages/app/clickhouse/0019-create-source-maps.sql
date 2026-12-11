-- Source maps, stored decoded so a minified browser frame resolves at read
-- time with an ASOF JOIN. The app writes both tables
-- (src/data/source-maps/store.ts): the segments first, then the manifest row,
-- so a manifest row means its segments are complete. A crashed upload leaves
-- segments no manifest names, and its retry inserts the same rows, which the
-- ReplacingMergeTree collapses.
--
-- retention_days is the longest of the tenant's trace, log and profile
-- windows, stamped at upload: a map lives at least as long as the telemetry
-- it resolves. Re-uploading a map renews it. The monthly partition and
-- ttl_only_drop_parts keep a row up to a month past that, never less.

-- One row per uploaded map. version is '' when the upload named none.
-- map_id is the sha256 of the map's normalized sources, names and mappings.
CREATE TABLE IF NOT EXISTS app.source_maps
(
    tenant_id LowCardinality(String),
    service LowCardinality(String),
    -- URL path of the minified file, as path(url) gives it: /assets/index-a1b2.js
    bundle_path String,
    version String,
    map_id String,
    repository String,
    revision String,
    uploaded_at DateTime64(3),
    retention_days UInt16,
    CONSTRAINT retention_days_set CHECK retention_days > 0
)
ENGINE = ReplacingMergeTree(uploaded_at)
PARTITION BY (retention_days, toYYYYMM(uploaded_at, 'UTC'))
ORDER BY (tenant_id, service, bundle_path, version)
TTL toDate(uploaded_at, 'UTC') + toIntervalDay(retention_days)
SETTINGS ttl_only_drop_parts = 1;

-- One row per mapping segment. Positions are 1-based, as browsers report
-- them. A segment with no source (a VLQ segment of length 1) has file = ''
-- and zero line and col, so the ASOF JOIN still lands on it and the frame
-- resolves to nothing, as source map consumers do.
CREATE TABLE IF NOT EXISTS app.source_map_segments
(
    tenant_id LowCardinality(String),
    map_id String,
    gen_line UInt32 CODEC(Delta, ZSTD(1)),
    gen_col UInt32 CODEC(Delta, ZSTD(1)),
    -- Repo-relative path of the original file.
    file LowCardinality(String),
    line UInt32,
    col UInt32,
    -- Original identifier at this position, '' when the segment has none.
    name LowCardinality(String),
    uploaded_at DateTime64(3),
    retention_days UInt16,
    CONSTRAINT retention_days_set CHECK retention_days > 0
)
ENGINE = ReplacingMergeTree(uploaded_at)
PARTITION BY (retention_days, toYYYYMM(uploaded_at, 'UTC'))
ORDER BY (tenant_id, map_id, gen_line, gen_col)
TTL toDate(uploaded_at, 'UTC') + toIntervalDay(retention_days)
SETTINGS ttl_only_drop_parts = 1;

GRANT INSERT, SELECT ON app.source_maps TO app_admin;
GRANT INSERT, SELECT ON app.source_map_segments TO app_admin;

-- The frames of a JavaScript stack trace, innermost first. Chrome, Firefox and
-- Safari frames all end with url:line:col; a line without that (the message,
-- `at Array.map (<anonymous>)`, `[native code]`) is not a frame. fn is the
-- function name as the browser printed it.
CREATE OR REPLACE FUNCTION everrStackFrames AS (stack) ->
  arrayMap(
    g -> CAST((if(g[1] != '', g[1], g[2]), g[3], toUInt32(g[4]), toUInt32(g[5])), 'Tuple(fn String, url String, line UInt32, col UInt32)'),
    arrayFilter(
      g -> notEmpty(g),
      arrayMap(l -> extractGroups(l, '^\\s*(?:at\\s+(?:async\\s+)?(?:(.+?)\\s+\\()?|(.*?)@)(.+?):(\\d+):(\\d+)\\)?\\s*$'), splitByChar('\n', stack))
    )
  );

-- One row per frame of `stack`, in stack order (frame 0 is innermost):
--   fn, url, line, col          the frame as the browser printed it
--   file, orig_line, orig_col   original position; '' and 0 when unresolved
--   name                        original identifier at this position
--   function                    for call-site stacks, the function this frame
--                               is in: the name at frame + 1, the call that
--                               invoked it. '' for the outermost frame.
--   repository, revision        of the map that resolved the frame
-- The map for a frame is the one uploaded for (service, path(url)) with this
-- exact version, else the one uploaded with no version. A map uploaded for
-- another version is never used.
--
-- The view runs with the caller's rights, so row policies on both tables
-- scope it to the caller's tenant. Profiles do not call it (a parameterized
-- view takes literals, not subqueries) and repeat the same two steps inline.
CREATE OR REPLACE VIEW app.symbolicate AS
WITH
  frames AS (
    SELECT
      toUInt32(i - 1) AS frame,
      f.fn AS fn,
      f.url AS url,
      f.line AS line,
      f.col AS col,
      path(f.url) AS bundle_path
    FROM (
      SELECT everrStackFrames({stack:String}) AS all_frames
    )
    ARRAY JOIN all_frames AS f, arrayEnumerate(all_frames) AS i
  ),
  chosen AS (
    SELECT
      bundle_path,
      argMax(map_id, (version = {version:String}, uploaded_at)) AS map_id,
      argMax(repository, (version = {version:String}, uploaded_at)) AS repository,
      argMax(revision, (version = {version:String}, uploaded_at)) AS revision
    FROM app.source_maps
    WHERE service = {service:String}
      AND version IN ({version:String}, '')
      AND bundle_path IN (SELECT bundle_path FROM frames)
    GROUP BY bundle_path
  ),
  resolved AS (
    SELECT p.frame AS frame, p.fn AS fn, p.url AS url, p.line AS line, p.col AS col,
      s.file AS file, s.line AS orig_line, s.col AS orig_col, s.name AS name,
      c.repository AS repository, c.revision AS revision
    FROM frames AS p
    LEFT JOIN chosen AS c ON c.bundle_path = p.bundle_path
    ASOF LEFT JOIN (
      SELECT map_id, gen_line, gen_col, file, line, col, name
      FROM app.source_map_segments
      WHERE map_id IN (SELECT map_id FROM chosen)
    ) AS s ON s.map_id = c.map_id AND s.gen_line = p.line AND p.col >= s.gen_col
  )
SELECT
  frame, fn, url, line, col, file, orig_line, orig_col, name,
  leadInFrame(name) OVER (ORDER BY frame ROWS BETWEEN CURRENT ROW AND 1 FOLLOWING) AS `function`,
  repository, revision
FROM resolved
ORDER BY frame;
