// Browser frames resolved through the source maps stored for their service
// and version, at read time. The two steps are app.symbolicate's (migration
// 0019): pick the map for (service, version, path(url)), then ASOF JOIN its
// segments. The view takes literals, not a table, so they are repeated here;
// symbolicate.integration.test.ts runs both on the same positions.

/** A browser frame's file is its script URL. */
const SCRIPT_URL_PATTERN = "'^https?://'";

/**
 * The service and version a browser stack ran in, which pick its maps. Other
 * stacks get none, so they group as they always have.
 */
export const RELEASE_SQL = `if(arrayExists(f -> match(f, ${SCRIPT_URL_PATTERN}), FileNames), (ServiceName, ResourceAttributes['service.version']), ('', ''))`;

function frameKeySql(
  service: string,
  version: string,
  url: string,
  line: string,
  hexAddress: string,
) {
  return `concat(${service}, '\\0', ${version}, '\\0', ${url}, '\\0', toString(${line}), '\\0', ${hexAddress})`;
}

/**
 * A scalar named `source_map_frames`: the browser frames of the rows `where`
 * selects that a map resolves, as parallel arrays.
 *
 * The profiler reports where a function is defined, at the start of its
 * parameters. Its original name is the segment named where the browser's
 * minified name ends right there (`function t(`, `multiply(`) or one `=`
 * earlier (`t=e=>`). The segment at the position itself would name the first
 * parameter of `e=>` or the callee of `use(()=>…)`.
 */
export function sourceMapFramesSql(table: string, where: string): string {
  const frames = `
          FROM ${table}
          ARRAY JOIN arrayFilter(i -> match(FileNames[i], ${SCRIPT_URL_PATTERN}), arrayEnumerate(FileNames)) AS i
          WHERE ${where}
            AND ServiceName IN (SELECT service FROM source_maps)`;
  return /* sql */ `(
      WITH
        (
          SELECT groupUniqArray(map_id)
          FROM source_maps
          WHERE (service, bundle_path, version) IN (
            SELECT DISTINCT ServiceName, path(FileNames[i]), arrayJoin([ResourceAttributes['service.version'], ''])${frames}
          )
        ) AS maps,
        manifest AS (
          SELECT
            service,
            bundle_path,
            version,
            argMax(map_id, uploaded_at)     AS map,
            argMax(repository, uploaded_at) AS repository,
            argMax(revision, uploaded_at)   AS revision
          FROM source_maps
          WHERE has(maps, map_id)
          GROUP BY service, bundle_path, version
        ),
        named AS (
          SELECT map_id, gen_line, gen_col, name
          FROM source_map_segments
          WHERE has(maps, map_id) AND name != ''
        ),
        chosen AS (
          SELECT
            p.service AS service,
            p.version AS version,
            p.url     AS url,
            p.line    AS line,
            p.col     AS col,
            p.fn      AS fn,
            if(exact.map != '', exact.map, unversioned.map)               AS map_id,
            if(exact.map != '', exact.repository, unversioned.repository) AS repository,
            if(exact.map != '', exact.revision, unversioned.revision)     AS revision
          FROM (
            SELECT DISTINCT
              ServiceName                           AS service,
              ResourceAttributes['service.version'] AS version,
              FileNames[i]                          AS url,
              LineNumbers[i]                        AS line,
              Addresses[i]                          AS col,
              FunctionNames[i]                      AS fn${frames}
          ) AS p
          LEFT JOIN manifest AS exact
            ON exact.service = p.service AND exact.bundle_path = path(p.url) AND exact.version = p.version
          LEFT JOIN manifest AS unversioned
            ON unversioned.service = p.service AND unversioned.bundle_path = path(p.url) AND unversioned.version = ''
        )
      SELECT CAST(
        (groupArray(key), groupArray(name), groupArray(file), groupArray(line), groupArray(repository), groupArray(revision)),
        'Tuple(keys Array(String), names Array(String), files Array(String), lines Array(Int32), repositories Array(String), revisions Array(String))'
      )
      FROM (
        SELECT
          ${frameKeySql("c.service", "c.version", "c.url", "c.line", "hex(c.col)")} AS key,
          multiIf(
            NOT match(c.fn, '^[A-Za-z_$][A-Za-z0-9_$]*$'), c.fn,
            at_end.name != '', at_end.name,
            before_eq.name != '', before_eq.name,
            c.fn
          ) AS name,
          s.file AS file,
          toInt32(s.line) AS line,
          c.repository AS repository,
          c.revision AS revision
        FROM chosen AS c
        ASOF LEFT JOIN (
          SELECT map_id, gen_line, gen_col, file, line
          FROM source_map_segments
          WHERE has(maps, map_id)
        ) AS s ON s.map_id = c.map_id AND s.gen_line = c.line AND c.col >= s.gen_col
        LEFT JOIN named AS at_end
          ON at_end.map_id = c.map_id AND at_end.gen_line = c.line AND at_end.gen_col = c.col - length(c.fn)
        LEFT JOIN named AS before_eq
          ON before_eq.map_id = c.map_id AND before_eq.gen_line = c.line AND before_eq.gen_col = c.col - length(c.fn) - 1
        WHERE s.file != ''
      )
    ) AS source_map_frames`;
}

/** Column expressions of one row of frames, its arrays leaf first. */
type FrameColumns = {
  service: string;
  version: string;
  functionNames: string;
  fileNames: string;
  lineNumbers: string;
  /** The address of frame `i` in hex, as `hex()` writes it. */
  hexAddress: (i: string) => string;
};

/**
 * A row's frames with each one a map resolves rewritten to its original
 * name, file and line, so it groups by (name, file) as a server frame does.
 * The rest keep what the profiler sent.
 */
export function resolvedFramesSql(c: FrameColumns) {
  // Each frame's index in source_map_frames, 0 when no map resolves it.
  // transform looks keys up in a hash table; a Map would scan per frame.
  const key = frameKeySql(
    c.service,
    c.version,
    `${c.fileNames}[i]`,
    `${c.lineNumbers}[i]`,
    c.hexAddress("i"),
  );
  const hits = `arrayMap(i -> transform(${key}, source_map_frames.keys, arrayEnumerate(source_map_frames.keys), 0), arrayEnumerate(${c.fileNames}))`;
  // Unsymbolized native frames can leave the names shorter than the files.
  const nameHits = `arrayResize(${hits}, length(${c.functionNames}))`;
  return {
    functionNames: `arrayMap((f, h) -> if(h = 0, f, source_map_frames.names[h]), ${c.functionNames}, ${nameHits})`,
    fileNames: `arrayMap((f, h) -> if(h = 0, f, source_map_frames.files[h]), ${c.fileNames}, ${hits})`,
    lineNumbers: `arrayMap((l, h) -> if(h = 0, l, source_map_frames.lines[h]), ${c.lineNumbers}, ${hits})`,
    /** Any resolved frame's index, for the map's repository and revision. */
    anyHit: `arrayMax(${hits})`,
  };
}

/**
 * `query` with its browser frames resolved: it must return the frame arrays
 * under the names `rowToStack` reads and the release as `release`.
 * `where` selects the rows whose frames to resolve.
 */
export function withSourceMaps(
  query: string,
  table: string,
  where: string,
  { sources }: { sources: boolean },
): string {
  const frames = resolvedFramesSql({
    service: "row.release.1",
    version: "row.release.2",
    functionNames: "row.functionNames",
    fileNames: "row.fileNames",
    lineNumbers: "row.lineNumbers",
    hexAddress: (i) => `row.addresses[${i}]`,
  });
  const replace = [
    `${frames.functionNames} AS functionNames`,
    `${frames.fileNames} AS fileNames`,
    `${frames.lineNumbers} AS lineNumbers`,
  ];
  if (sources) {
    // A browser sends no vcs.* attributes; the map names the code it came from.
    const own = "row.repository != '' AND row.revision != ''";
    replace.push(
      `if(${own}, row.repository, source_map_frames.repositories[${frames.anyHit}]) AS repository`,
      `if(${own}, row.revision, source_map_frames.revisions[${frames.anyHit}]) AS revision`,
    );
  }
  return /* sql */ `
    WITH ${sourceMapFramesSql(table, where)}
    SELECT * REPLACE (
      ${replace.join(",\n      ")}
    )
    FROM (${query}) AS row`;
}
