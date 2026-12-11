import { insertRows } from "#app/lib/clickhouse-writer.ts";
import { retentionForOrg } from "#app/lib/retention.server.ts";
import { decodeSourceMap } from "./decode";

export interface SourceMapUpload {
  organizationId: string;
  service: string;
  /** URL path of the minified file: /assets/index-a1b2.js */
  bundlePath: string;
  /** '' when the upload names no version. */
  version: string;
  repository: string;
  revision: string;
  /** The map file's directory, relative to the repository root. */
  mapDir: string;
  /** The map file's JSON text. */
  map: string;
}

/**
 * Decode a map and store it: the segments first, then the manifest row that
 * makes them visible. Storing the same map again converges on the same rows.
 * Throws SourceMapError for a map that cannot be stored.
 */
export async function storeSourceMap(upload: SourceMapUpload): Promise<{ mapId: string }> {
  const { mapId, segments } = decodeSourceMap(upload.map, upload.mapDir);
  const retention = await retentionForOrg(upload.organizationId);
  const stamp = {
    organizationId: upload.organizationId,
    uploaded_at: new Date().toISOString(),
    retention_days: Math.max(retention.tracesDays, retention.logsDays, retention.profilesDays),
  };
  const settings = { date_time_input_format: "best_effort" } as const;

  await insertRows(
    "source_map_segments",
    segments.map((segment) => ({ ...stamp, map_id: mapId, ...segment })),
    settings,
  );
  await insertRows(
    "source_maps",
    [
      {
        ...stamp,
        service: upload.service,
        bundle_path: upload.bundlePath,
        version: upload.version,
        map_id: mapId,
        repository: upload.repository,
        revision: upload.revision,
      },
    ],
    settings,
  );
  return { mapId };
}
