import { createHash } from "node:crypto";
import { posix } from "node:path";
import { decode } from "@jridgewell/sourcemap-codec";
import { z } from "zod";

/**
 * One row of app.source_map_segments. Positions are 1-based, as browsers
 * report them. A segment with no source has file '' and line and col 0.
 */
export interface SourceMapSegment {
  gen_line: number;
  gen_col: number;
  file: string;
  line: number;
  col: number;
  name: string;
}

export interface DecodedSourceMap {
  /** sha256 hex of the map's resolved sources, names and mappings. */
  mapId: string;
  segments: SourceMapSegment[];
}

/** The map cannot be stored: not JSON, not a version 3 map, or an index map. */
export class SourceMapError extends Error {
  override name = "SourceMapError";
}

const sourceMapSchema = z.object({
  version: z.literal(3),
  sources: z.array(z.string().nullable()),
  names: z.array(z.string()).default([]),
  mappings: z.string(),
  sourceRoot: z.string().default(""),
});

const WEBPACK_SOURCE = /^webpack:\/\/[^/]*\/([^?]*)/;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * A source as a repo-relative path. `mapDir` is the map file's directory
 * relative to the repository root. Webpack names a source relative to its
 * build context, which this takes to be the repository root. A source under
 * another URL scheme is kept as written.
 */
function resolveSource(source: string | null, sourceRoot: string, mapDir: string): string {
  if (source === null) return "";
  const webpack = WEBPACK_SOURCE.exec(source);
  if (webpack) return posix.normalize(webpack[1]);
  if (URL_SCHEME.test(source)) return source;
  const rooted = posix.join(sourceRoot, source);
  return rooted.startsWith("/") ? rooted : posix.join(mapDir, rooted);
}

/**
 * Decode a source map into the rows app.source_map_segments stores.
 *
 * Where a line has two segments at one column, the first is kept, which is
 * the one source map consumers resolve to.
 */
export function decodeSourceMap(raw: string, mapDir: string): DecodedSourceMap {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new SourceMapError("The source map is not valid JSON.");
  }
  if (json !== null && typeof json === "object" && "sections" in json) {
    throw new SourceMapError("Index source maps (with sections) are not supported.");
  }
  const parsed = sourceMapSchema.safeParse(json);
  if (!parsed.success) {
    throw new SourceMapError(`Not a version 3 source map: ${z.prettifyError(parsed.error)}`);
  }
  const { names, mappings, sourceRoot } = parsed.data;
  const sources = parsed.data.sources.map((source) => resolveSource(source, sourceRoot, mapDir));

  const segments: SourceMapSegment[] = [];
  for (const [lineIndex, line] of decode(mappings).entries()) {
    let lastCol = -1;
    for (const segment of line.sort((a, b) => a[0] - b[0])) {
      if (segment[0] === lastCol) continue;
      lastCol = segment[0];
      const gen_line = lineIndex + 1;
      const gen_col = segment[0] + 1;
      if (segment.length === 1) {
        segments.push({ gen_line, gen_col, file: "", line: 0, col: 0, name: "" });
        continue;
      }
      const file = sources[segment[1]];
      const name = segment.length === 5 ? names[segment[4]] : "";
      if (file === undefined || name === undefined) {
        throw new SourceMapError(
          `Segment at line ${gen_line}, column ${gen_col} points past the sources or names.`,
        );
      }
      segments.push({ gen_line, gen_col, file, line: segment[2] + 1, col: segment[3] + 1, name });
    }
  }

  const mapId = createHash("sha256")
    .update(JSON.stringify({ sources, names, mappings }))
    .digest("hex");
  return { mapId, segments };
}
