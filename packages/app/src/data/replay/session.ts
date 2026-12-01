import "@tanstack/react-start/server-only";

import { SpanStatusCode, trace } from "@opentelemetry/api";
import { query, queryLines } from "#app/lib/clickhouse.ts";
import { distance, hexId } from "./quote.ts";

const MAX_CLIPS = 20;
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
/** When no Clip covers --at, the error names this many of the nearest. */
const NEAREST_CLIPS = 3;
/** Clips are searched this far either side of --at (overlap, plus the start lookback). */
const AT_RADIUS_MS = 5 * 60 * 1000;

/**
 * How far before a search window a Clip may start and still be found: a
 * buffered Clip starts at a Generation, which can be hours older than the
 * moment that cut it.
 */
const CLIP_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/**
 * ClickHouse renders DateTime64 through its query timezone, so civil-format
 * strings would be re-parsed by `new Date(...)` in the Node host's timezone
 * and silently shift by the offset between the two. Every timestamp crosses
 * the boundary as an epoch number instead (ISO-8601 UTC strings parse with
 * best_effort where a string parameter is unavoidable).
 */
const QUERY_SETTINGS = { date_time_input_format: "best_effort" } as const;

/** A time range. Epoch-ms precision; both ends included. */
export type TimeWindow = { from: Date; to: Date };

/**
 * A Clip as the reader decodes it from the Segments in `recordings`: a time
 * range of one Stream. A Clip is the Segments of one Stream with the same
 * `clip_start_ms` (one run of overlapping Clips), from `clip_start_ms` to the last
 * `segment_end_ms` of the run. Its end is the last time a Segment said the Stream
 * was complete, so it falls short of the close when the page unloaded first.
 * Its id is that of the first Clip that opened in the run: a run whose opening
 * Segment was lost has none and is not a Clip.
 */
export type ClipWindow = {
  clipId: string;
  streamId: string;
  serviceName: string;
  start: Date;
  end: Date;
};

/**
 * An expected outcome a caller can act on. The message is written for an
 * agent, in the words of the CLI flags, and quotes or validates every id it
 * names.
 */
export class ReplayError extends Error {
  constructor(
    readonly code: "bad_request" | "outside_clip" | "not_found" | "too_large",
    message: string,
  ) {
    super(message);
    this.name = "ReplayError";
  }
}

type ClipRow = { serviceName: string; startMs: number; endMs: number; clipId: string };

/** Where loadClips looks for the Clips around a moment: 5 minutes either side. */
export function windowAround(atMs: number): TimeWindow {
  return { from: new Date(atMs - AT_RADIUS_MS), to: new Date(atMs + AT_RADIUS_MS) };
}

/** How long after the end of a search window a Clip's Segments are still looked for. */
const CLIP_REACH_MS = 60 * 60 * 1000;

/**
 * The Clips of one Stream whose [start, end] overlaps the window, at most
 * MAX_CLIPS: those covering `atMs` first (the one ending last first), then
 * the nearest. A Clip may start up to CLIP_LOOKBACK_MS before the window.
 *
 * A Clip is the Segments of one Stream with the same `clip_start_ms`. The
 * grouping also collapses rows duplicated by at-least-once delivery. Its
 * Segments are looked for from CLIP_LOOKBACK_MS before the window to
 * CLIP_REACH_MS after it.
 */
export async function loadClips(
  organizationId: string,
  streamId: string,
  window: TimeWindow,
  atMs: number,
): Promise<ClipWindow[]> {
  // The id is that of the first Clip that opened in the run.
  const rows = await query<ClipRow>(
    `
SELECT
  any(ServiceName) AS serviceName,
  clip_start_ms AS startMs,
  max(segment_end_ms) AS endMs,
  argMinIf(clip_id, segment_index, clip_id != '') AS clipId
FROM recordings
WHERE stream_id = {stream:String}
  AND Timestamp >= fromUnixTimestamp64Milli({startFromMs: Int64})
  AND Timestamp <= fromUnixTimestamp64Milli({toMs: Int64} + {reachMs: Int64})
GROUP BY clip_start_ms
HAVING clipId != ''
  AND startMs >= {startFromMs: Int64}
  AND startMs <= {toMs: Int64}
  AND endMs >= {fromMs: Int64}
ORDER BY greatest(0, startMs - {atMs:Int64}, {atMs:Int64} - endMs), endMs DESC
LIMIT 1 BY clipId
LIMIT {cap:UInt16}
`,
    organizationId,
    {
      stream: streamId,
      startFromMs: window.from.getTime() - CLIP_LOOKBACK_MS,
      fromMs: window.from.getTime(),
      toMs: window.to.getTime(),
      reachMs: CLIP_REACH_MS,
      atMs,
      cap: MAX_CLIPS,
    },
    QUERY_SETTINGS,
  );
  // A run without a service names no Segments to read.
  return rows
    .filter((r) => r.clipId && r.serviceName)
    .map((r) => ({
      clipId: r.clipId,
      streamId,
      serviceName: r.serviceName,
      start: new Date(Number(r.startMs)),
      end: new Date(Number(r.endMs)),
    }));
}

const covers = (c: ClipWindow, ms: number) => c.start.getTime() <= ms && ms <= c.end.getTime();

/**
 * The Clip to read the page at `atMs` from: of the Clips covering it, the one
 * that ends last, so the page can be read the furthest after it. None found is
 * not_found; none covering is outside_clip naming the nearest.
 */
export function select(
  clips: ClipWindow[],
  streamId: string,
  atMs: number,
  window: TimeWindow,
): ClipWindow {
  const covering = clips
    .filter((c) => covers(c, atMs))
    .sort((a, b) => b.end.getTime() - a.end.getTime())[0];
  if (covering) return covering;
  const stream = `stream ${hexId(streamId)}`;
  if (clips.length === 0) {
    throw new ReplayError(
      "not_found",
      `No Clip of ${stream} overlaps ${window.from.toISOString()}..${window.to.toISOString()} (5 minutes either side of --at). Find Clips in the \`recordings\` table.`,
    );
  }
  const gap = (c: ClipWindow) =>
    atMs < c.start.getTime() ? c.start.getTime() - atMs : atMs - c.end.getTime();
  const nearest = [...clips]
    .sort((a, b) => gap(a) - gap(b))
    .slice(0, NEAREST_CLIPS)
    .map(
      (c) =>
        `clip ${hexId(c.clipId)} ${c.start.toISOString()}..${c.end.toISOString()} (${
          atMs < c.start.getTime()
            ? `starts ${distance(gap(c))} after`
            : `ends ${distance(gap(c))} before`
        } that instant)`,
    );
  throw new ReplayError(
    "outside_clip",
    `No Clip covers ${new Date(atMs).toISOString()} in ${stream}. Nearest: ${nearest.join("; ")}. Pass an --at inside a Clip.`,
  );
}

// The Segments of a Clip's Stream, from the Clip's start up to a moment, by
// time and not by `clip_start_ms`: an event leaves the page once, so the events
// of a Clip can sit in Segments sent in an earlier run. A Segment with the
// body `[]` holds no events and is read like any other.
const SEGMENT_SCOPE = `
FROM recordings
WHERE ServiceName = {service:String}
  AND stream_id = {stream:String}
  AND Timestamp >= fromUnixTimestamp64Nano(toInt64({fromMs: Int64}) * 1000000)
  AND Timestamp <= fromUnixTimestamp64Nano(toInt64({toMs: Int64}) * 1000000)`;

const segmentScope = (clip: ClipWindow, at: Date) => ({
  service: clip.serviceName,
  stream: clip.streamId,
  fromMs: clip.start.getTime(),
  toMs: at.getTime(),
});

/** What SEGMENT_ROWS reads: the Segments up to `at`, and the indexes to the Clip's end. */
const rowsScope = (clip: ClipWindow, at: Date) => ({
  ...segmentScope(clip, at),
  endMs: clip.end.getTime(),
});

/** The Body bytes of the Segments the page at `at` needs. */
async function segmentBytes(organizationId: string, clip: ClipWindow, at: Date): Promise<number> {
  const [row] = await query<{ bytes: number }>(
    `SELECT sum(length(Body)) AS bytes${SEGMENT_SCOPE}`,
    organizationId,
    segmentScope(clip, at),
    QUERY_SETTINGS,
  );
  return Number(row?.bytes ?? 0);
}

/**
 * The Body bytes of the Clip's Segments with each index once, as CLIP_ROWS
 * returns them. A delivery repeated with a different Body counts as its
 * largest, so this is never below what is read.
 */
async function clipBytes(organizationId: string, clip: ClipWindow): Promise<number> {
  const [row] = await query<{ bytes: number }>(
    `SELECT sum(size) AS bytes FROM (SELECT max(length(Body)) AS size${SEGMENT_SCOPE} GROUP BY segment_index)`,
    organizationId,
    segmentScope(clip, clip.end),
    QUERY_SETTINGS,
  );
  return Number(row?.bytes ?? 0);
}

// The Segments of the Stream that start up to an hour before the Clip. The
// SDK numbers Segments in send order, and a Clip opened later in a run can
// reach further back and send an older Generation after a newer one, so such a
// Segment can hold an index between two the Clip read. Their indexes (not their bodies) tell a hole from
// a Segment that is merely not part of this Clip. The bound keeps the scan
// finite on a long Stream.
const EARLIER_SCOPE = `
FROM recordings
WHERE ServiceName = {service:String}
  AND stream_id = {stream:String}
  AND Timestamp < fromUnixTimestamp64Nano(toInt64({fromMs: Int64}) * 1000000)
  AND Timestamp >= fromUnixTimestamp64Nano(toInt64({fromMs: Int64}) * 1000000) - toIntervalHour(1)`;

// The Segments of the Clip, then the indexes of the earlier ones with an empty
// Body and `earlier` = 1.
const SEGMENT_UNION = `
SELECT
  segment_index,
  Body,
  toString(LogAttributes.\`everr.recording.event.index\`) AS event_index,
  toString(LogAttributes.\`everr.recording.event.piece\`) AS piece,
  toString(LogAttributes.\`everr.recording.event.pieces\`) AS pieces,
  0 AS earlier${SEGMENT_SCOPE}
UNION ALL
SELECT segment_index, '' AS Body, '' AS event_index, '' AS piece, '' AS pieces, 1 AS earlier${EARLIER_SCOPE}`;

// The indexes of the Segments of the Clip after the moment read, up to the
// Clip's end. The page read does not need their events, but their indexes tell
// a Segment missing just before the moment from one sent out of time order.
const LATER_SCOPE = `
FROM recordings
WHERE ServiceName = {service:String}
  AND stream_id = {stream:String}
  AND Timestamp > fromUnixTimestamp64Nano(toInt64({toMs: Int64}) * 1000000)
  AND Timestamp <= fromUnixTimestamp64Nano(toInt64({endMs: Int64}) * 1000000)`;

// All of them in index order, each delivery as a row, then (`later` = 1, with
// `earlier` = 1 and an empty Body) the indexes of the Clip after the moment.
const SEGMENT_ROWS = `
SELECT segment_index, Body, event_index, piece, pieces, earlier, later
FROM (
  SELECT *, 0 AS later FROM (${SEGMENT_UNION}
  )
  UNION ALL
  SELECT segment_index, '' AS Body, '' AS event_index, '' AS piece, '' AS pieces, 1 AS earlier, 1 AS later${LATER_SCOPE}
)
ORDER BY segment_index
`;

// The same, each index once, for a reader that keeps the Bodies: Segments
// delivered again are collapsed here, so what leaves ClickHouse is no larger
// than what clipBytes counted. Of the deliveries of an index with different
// Bodies, the one with the lowest hash stays and conflict is 1.
const CLIP_ROWS = `
SELECT
  segment_index,
  earlier,
  argMin(Body, h) AS Body,
  argMin(event_index, h) AS event_index,
  argMin(piece, h) AS piece,
  argMin(pieces, h) AS pieces,
  uniqExact(body_hash) > 1 AS conflict
FROM (
  SELECT *, cityHash64(Body) AS body_hash, cityHash64(Body, event_index, piece, pieces) AS h
  FROM (${SEGMENT_UNION}
  )
)
GROUP BY segment_index, earlier
ORDER BY segment_index
`;

/**
 * The Segment rows the page at `at` needs, from the Clip's start, as the JSON
 * lines ClickHouse writes: `{segment_index, Body, event_index, piece, pieces,
 * earlier, later}`. `earlier` is 1 on a row that only names the index of a
 * Segment, with an empty Body: one from before the Clip, or (`later` is 1) one
 * of the Clip after `at`, up to its end. They are passed on unparsed: the CLI
 * rebuilds the page. A read over MAX_SEGMENT_BYTES is refused before any
 * row is read.
 */
export async function segmentLines(
  organizationId: string,
  clip: ClipWindow,
  at: Date,
): Promise<AsyncIterable<string>> {
  const bytes = await segmentBytes(organizationId, clip, at);
  if (bytes > MAX_SEGMENT_BYTES) {
    throw new ReplayError(
      "too_large",
      `The page at ${at.toISOString()} needs ${Math.ceil(bytes / 1024 / 1024)} MiB of Segments, over the ${MAX_SEGMENT_BYTES / 1024 / 1024} MiB a read allows.`,
    );
  }
  return queryLines(SEGMENT_ROWS, organizationId, rowsScope(clip, at), QUERY_SETTINGS);
}

// The in-app player: every event of one Clip, parsed here and sent to the
// browser that plays it.

type RrwebEvent = {
  type: number;
  timestamp: number;
  data: Record<string, unknown>;
};

type Gap =
  | { kind: "index"; streamId: string; after: number; missing: number }
  | { kind: "piece"; streamId: string; eventIndex: number }
  | { kind: "conflict"; streamId: string; segmentIndex: number };

export type ClipEvents = { events: RrwebEvent[]; gaps: Gap[] };

type ClipByIdRow = ClipRow & { streamId: string; openedTrigger: string; sessionId: string };

/**
 * The Clip with an id: the run of Segments that holds the Segment opening it,
 * under that id and that Clip's own trigger. A Clip that opened second in a run
 * is the run too. `atMs` is the start of the run: the opening Segment is
 * searched an hour either side of it, and the run must start within that hour.
 * None, an id in two runs, or a run missing its Stream, service, Session or
 * trigger is undefined.
 */
async function loadClipById(
  organizationId: string,
  clipId: string,
  atMs: number,
): Promise<ClipWindow | undefined> {
  const lookbackMs = 60 * 60 * 1000;
  const rows = await query<ClipByIdRow>(
    `
SELECT
  any(ServiceName) AS serviceName,
  clip_start_ms AS startMs,
  max(segment_end_ms) AS endMs,
  {clipId:String} AS clipId,
  stream_id AS streamId,
  any(session_id) AS sessionId,
  anyIf(trigger, clip_id = {clipId:String}) AS openedTrigger
FROM recordings
WHERE (stream_id, clip_start_ms) IN (
    SELECT stream_id, clip_start_ms
    FROM recordings
    WHERE clip_id = {clipId:String}
      AND Timestamp >= fromUnixTimestamp64Milli({fromMs: Int64})
      AND Timestamp <= fromUnixTimestamp64Milli({toMs: Int64})
  )
  AND Timestamp >= fromUnixTimestamp64Milli({fromMs: Int64})
  AND Timestamp <= fromUnixTimestamp64Milli({toMs: Int64} + {reachMs: Int64})
GROUP BY stream_id, clip_start_ms
HAVING startMs >= {fromMs: Int64} AND startMs <= {toMs: Int64}
LIMIT 2
`,
    organizationId,
    { clipId, fromMs: atMs - lookbackMs, toMs: atMs + lookbackMs, reachMs: CLIP_REACH_MS },
    QUERY_SETTINGS,
  );
  // The grouping collapses rows duplicated by at-least-once delivery. One Clip
  // id in two runs is not a Clip this reader can place, and a second row says
  // so, so no more are read.
  if (rows.length !== 1) return undefined;
  const r = rows[0];
  if (!r?.clipId || !r.streamId || !r.serviceName || !r.sessionId) return undefined;
  if (
    r.openedTrigger !== "error" &&
    r.openedTrigger !== "network" &&
    r.openedTrigger !== "manual"
  ) {
    return undefined;
  }
  return {
    clipId: r.clipId,
    streamId: r.streamId,
    serviceName: r.serviceName,
    start: new Date(Number(r.startMs)),
    end: new Date(Number(r.endMs)),
  };
}

type StoredSegment = {
  segmentIndex: number;
  body: string;
  eventIndex: string;
  piece: string;
  pieces: string;
};

type SegmentRow = {
  segment_index: number;
  Body: string;
  event_index: string;
  piece: string;
  pieces: string;
  earlier: number;
  conflict?: number;
};

/**
 * The Segments of a Clip's Stream from its start to its end, each index once,
 * and the indexes of the Segments from before it, which hold no events here.
 * A Clip over MAX_SEGMENT_BYTES is refused before any row is read, and the
 * rows are counted as they arrive, so no more is held than the limit.
 */
async function loadSegments(
  organizationId: string,
  clip: ClipWindow,
): Promise<{ segments: StoredSegment[]; earlier: number[]; gaps: Gap[] }> {
  const needed = await clipBytes(organizationId, clip);
  if (needed > MAX_SEGMENT_BYTES) {
    throw new ReplayError(
      "too_large",
      `The Clip needs ${Math.ceil(needed / 1024 / 1024)} MiB of Segments, over the ${MAX_SEGMENT_BYTES / 1024 / 1024} MiB a read allows.`,
    );
  }
  const lines = await queryLines(
    CLIP_ROWS,
    organizationId,
    segmentScope(clip, clip.end),
    QUERY_SETTINGS,
  );

  let bytes = 0;
  const gaps: Gap[] = [];
  const segments: StoredSegment[] = [];
  const earlier: number[] = [];

  for await (const line of lines) {
    const row: SegmentRow = JSON.parse(line);
    const index = Number(row.segment_index);
    if (Number(row.earlier) === 1) {
      earlier.push(index);
      continue;
    }
    bytes += Buffer.byteLength(row.Body);
    if (bytes > MAX_SEGMENT_BYTES) {
      throw new ReplayError(
        "too_large",
        `The Clip needs over ${MAX_SEGMENT_BYTES / 1024 / 1024} MiB of Segments, more than a read allows.`,
      );
    }
    if (Number(row.conflict) === 1) {
      gaps.push({ kind: "conflict", streamId: clip.streamId, segmentIndex: index });
    }
    segments.push({
      segmentIndex: index,
      body: row.Body,
      eventIndex: row.event_index,
      piece: row.piece,
      pieces: row.pieces,
    });
  }

  return { segments, earlier, gaps };
}

function reassemble(
  segments: StoredSegment[],
  earlier: number[],
  streamId: string,
): { events: RrwebEvent[]; gaps: Gap[] } {
  const ordered = [...segments].sort((a, b) => a.segmentIndex - b.segmentIndex);
  const events: RrwebEvent[] = [];
  const gaps: Gap[] = [];
  const open = new Map<string, { parts: string[]; count: number }>();

  // A Segment from before the Clip can sit between two read ones (send order
  // is not time order), so its index is no hole. Only those inside the read
  // range count: it is bounded by the read ones, not by the Stream.
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first && last) {
    const present = [...new Set([...ordered.map((s) => s.segmentIndex), ...earlier])]
      .filter((i) => i >= first.segmentIndex && i <= last.segmentIndex)
      .sort((a, b) => a - b);
    let after = present[0];
    for (const index of present) {
      if (after !== undefined && index - after > 1) {
        gaps.push({ kind: "index", streamId, after, missing: index - after - 1 });
      }
      after = index;
    }
  }

  for (const s of ordered) {
    if (!s.pieces) {
      const parsed = parseJson(s.body);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (isRrwebEvent(item)) events.push(item);
        }
      } else {
        gaps.push({ kind: "piece", streamId, eventIndex: s.segmentIndex });
      }
      continue;
    }
    const key = s.eventIndex;
    const count = Number(s.pieces);
    const piece = Number(s.piece);
    // The piece attributes are client-sent and index an array. An event in more
    // pieces than the Segments read can never complete, so that bounds both.
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > ordered.length ||
      !Number.isInteger(piece) ||
      piece < 0 ||
      piece >= count
    ) {
      gaps.push({ kind: "piece", streamId, eventIndex: Number(key) || s.segmentIndex });
      continue;
    }
    const slot = open.get(key) ?? { parts: [], count };
    slot.parts[piece] = s.body;
    slot.count = count;
    open.set(key, slot);
    if (slot.parts.filter((p) => p !== undefined).length === count) {
      try {
        const parsed: unknown = JSON.parse(slot.parts.join(""));
        if (isRrwebEvent(parsed)) events.push(parsed);
      } catch {
        gaps.push({ kind: "piece", streamId, eventIndex: Number(key) || s.segmentIndex });
      }
      open.delete(key);
    }
  }
  for (const [key] of open) {
    gaps.push({ kind: "piece", streamId, eventIndex: Number(key) || 0 });
  }
  return { events, gaps };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRrwebEvent(value: unknown): value is RrwebEvent {
  if (!value || typeof value !== "object") return false;
  if (!("type" in value) || !("timestamp" in value) || !("data" in value)) return false;
  return (
    typeof value.type === "number" &&
    typeof value.timestamp === "number" &&
    typeof value.data === "object" &&
    value.data !== null
  );
}

/**
 * The events of one Clip in time order, for the in-app player, ending at the
 * Clip's end. `atMs` is the Clip's start: its opening Segment is searched an
 * hour around it.
 */
export async function clipEvents(
  organizationId: string,
  clipId: string,
  atMs: number,
): Promise<ClipEvents> {
  const clip = await loadClipById(organizationId, clipId, atMs);
  if (!clip) throw new ReplayError("outside_clip", "no recording clip found near at");
  const { segments, earlier, gaps } = await loadSegments(organizationId, clip);
  const { events, gaps: streamGaps } = reassemble(segments, earlier, clip.streamId);
  const endMs = clip.end.getTime();
  return {
    events: events.filter((e) => e.timestamp <= endMs).sort((a, b) => a.timestamp - b.timestamp),
    gaps: [...gaps, ...streamGaps],
  };
}

/**
 * A ReplayError as the route's JSON answer `{ error, message }`. Anything else
 * is an opaque 500, logged and recorded on the request span: the route catches
 * it, so nothing upstream sees it.
 */
export function replayHttpError(error: unknown): Response {
  if (error instanceof ReplayError) {
    const status = error.code === "bad_request" ? 400 : error.code === "too_large" ? 413 : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  console.error("recording read failed", error);
  const span = trace.getActiveSpan();
  span?.recordException(error instanceof Error ? error : String(error));
  span?.setStatus({ code: SpanStatusCode.ERROR });
  return Response.json({ error: "internal" }, { status: 500 });
}
