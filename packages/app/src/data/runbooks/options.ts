import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import type { QueryClient } from "@tanstack/react-query";
import * as z from "zod";
import { PreviewStatusFieldSchema } from "#app/data/previews/overlay.ts";
import { findPage } from "./pages";
import { runbookSpecSchema } from "./schema";
import { getRunbook, listRunbooks } from "./server";

const runbooksQueryKey = ["runbooks"] as const;

const runbookDocumentSchema = z.object({
  document: z.object({
    kind: z.enum(["Runbook", "Notebook"]),
    metadata: z.object({ name: z.string(), project: z.string().optional() }),
    spec: runbookSpecSchema,
  }),
  previewStatus: PreviewStatusFieldSchema,
});

const runbookListSchema = z.array(
  z.object({
    slug: z.string(),
    project: z.string(),
    name: z.string(),
    folderPath: z.string(),
    previewStatus: PreviewStatusFieldSchema,
  }),
);

export const runbookOptions = (project: string, slug: string, preview?: string) =>
  appQueryOptions({
    queryKey: [...runbooksQueryKey, project, slug, preview ?? ""],
    queryFn: () => getRunbook({ data: { project, slug, preview } }),
    persister: localCache.persister(runbookDocumentSchema),
  });

export const runbookListOptions = (preview?: string) =>
  appQueryOptions({
    queryKey: [...runbooksQueryKey, "list", preview ?? ""],
    queryFn: () => listRunbooks({ data: { preview } }),
    persister: localCache.persister(runbookListSchema),
  });

/** From the cached document, else the cached list row (which has no page titles). */
export function cachedRunbookNames(
  queryClient: QueryClient,
  project: string,
  slug: string,
  preview: string | undefined,
  pagePath: string,
): { name?: string; pageTitle?: string } {
  const runbook = queryClient.getQueryData(runbookOptions(project, slug, preview).queryKey);
  if (runbook) {
    return {
      name: runbook.document.spec.display?.name ?? slug,
      pageTitle: pagePath ? findPage(runbook.document.spec, pagePath)?.title : undefined,
    };
  }
  return {
    name: queryClient
      .getQueryData(runbookListOptions(preview).queryKey)
      ?.find((row) => row.project === project && row.slug === slug)?.name,
  };
}
