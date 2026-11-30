import { QueryClient, type QueryKey, QueryObserver } from "@tanstack/react-query";
import { type Json, scopePersistentLocalCache } from "../lib/persistent-local-cache";
import { appQueryOptions } from "../lib/query-options";

const TEST_PAGE = { build: "test", userId: "test-user", organizationId: "test-organization" };

/**
 * Scopes the persistent local cache to a test page and stores the given
 * entries under it, each keyed as a query keys it: its query key, or its
 * `shared` key. Call `clearPersistentLocalCache` after each test.
 */
export async function seedPersistentLocalCache(entries: [QueryKey, Json][] = []): Promise<void> {
  scopePersistentLocalCache(TEST_PAGE);
  const queryClient = new QueryClient();
  await Promise.all(
    entries.map(([queryKey, data]) =>
      queryClient.fetchQuery(appQueryOptions({ queryKey, queryFn: () => data, persist: true })),
    ),
  );
  queryClient.clear();
}

/** What a query of the test page that keeps `entryKey` starts with: the stored data, or undefined. */
export function readPersistentLocalCache(entryKey: QueryKey): unknown {
  scopePersistentLocalCache(TEST_PAGE);
  const queryClient = new QueryClient();
  const stored = new QueryObserver(
    queryClient,
    appQueryOptions({ queryKey: entryKey, queryFn: (): Json => null, persist: true }),
  ).getCurrentResult().data;
  queryClient.clear();
  return stored;
}
