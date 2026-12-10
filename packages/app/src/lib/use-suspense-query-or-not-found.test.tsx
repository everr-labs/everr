import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { seedPersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { ensureCurrentQueryData } from "./use-suspense-query-or-not-found";

afterEach(() => localCache.clear());

it("fetches a document again on the next visit after its refresh found it gone", async () => {
  const getDocument = vi.fn<() => Promise<string>>().mockRejectedValueOnce(notFound());
  const documentQuery = appQueryOptions({
    queryKey: ["dashboards", "shop", "checkout", ""],
    queryFn: getDocument,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    persister: localCache.persister(z.string()),
  });
  await seedPersistentLocalCache([[documentQuery.queryKey, "stored"]]);
  const queryClient = new QueryClient();

  expect(await ensureCurrentQueryData(queryClient, documentQuery)).toBe("stored");
  await vi.waitFor(() =>
    expect(queryClient.getQueryState(documentQuery.queryKey)?.status).toBe("error"),
  );

  // The document is applied again before the next visit.
  getDocument.mockResolvedValue("applied again");
  expect(await ensureCurrentQueryData(queryClient, documentQuery)).toBe("applied again");
});
