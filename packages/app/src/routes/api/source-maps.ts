import { posix } from "node:path";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  canApplyMutate,
  requireOrgOrApiKeyMiddleware,
} from "#app/data/as-code/apply-auth.server.ts";
import { SourceMapError } from "#app/data/source-maps/decode.ts";
import { storeSourceMap } from "#app/data/source-maps/store.ts";

/**
 * The most a map may hold once decompressed. Decoding takes about 500 bytes
 * per segment, and a map's segment count follows its bundle's size, not the
 * sourcesContent that makes up most of a large map.
 */
export const MAX_SOURCE_MAP_BYTES = 32 << 20;

const text = z.string().max(1024);

/** A path from the repository root: relative, posix, normalized, inside the root. */
const repoRelativeDir = text
  .transform((dir) => posix.normalize(dir))
  .refine(
    (dir) => !posix.isAbsolute(dir) && dir !== ".." && !dir.startsWith("../"),
    "mapDir must be relative to the repository root",
  )
  .transform((dir) => (dir === "." || dir === "./" ? "" : dir.replace(/\/$/, "")));

const uploadQuery = z.object({
  service: text.min(1),
  version: text.default(""),
  bundlePath: text.startsWith("/", "bundlePath must start with /"),
  mapDir: repoRelativeDir,
  repository: z
    .union([
      z.literal(""),
      z.url({ protocol: /^https?$/, error: "repository must be an http(s) URL" }).max(1024),
    ])
    .default(""),
  revision: text.default(""),
});

/** The body as text, or null past the cap. A broken gzip stream throws. */
async function readMap(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > MAX_SOURCE_MAP_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const error = (status: number, message: string) => Response.json({ error: message }, { status });

// Authenticates like `everr apply`: an API key with the apply write
// capability, or a logged-in session.
export const Route = createFileRoute("/api/source-maps")({
  server: {
    middleware: [requireOrgOrApiKeyMiddleware],
    handlers: {
      POST: async ({ request, context }) => {
        if (!canApplyMutate(context.applyActions)) {
          return error(403, "API key is read-only: grant the apply write capability");
        }
        const query = uploadQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) return error(400, z.prettifyError(query.error));
        const encoding = request.headers.get("content-encoding") ?? "identity";
        if (encoding !== "gzip" && encoding !== "identity") {
          return error(415, `Unsupported Content-Encoding: ${encoding}`);
        }
        if (!request.body) return error(400, "The request has no source map.");

        let map: string | null;
        if (encoding === "gzip") {
          try {
            map = await readMap(request.body.pipeThrough(new DecompressionStream("gzip")));
          } catch {
            return error(400, "The request body is not valid gzip.");
          }
        } else {
          map = await readMap(request.body);
        }
        if (map === null) {
          return error(413, `The source map is over ${MAX_SOURCE_MAP_BYTES >> 20} MiB.`);
        }

        try {
          const stored = await storeSourceMap({
            organizationId: context.organization.id,
            ...query.data,
            map,
          });
          return Response.json(stored);
        } catch (cause) {
          if (cause instanceof SourceMapError) return error(400, cause.message);
          throw cause;
        }
      },
    },
  },
});
