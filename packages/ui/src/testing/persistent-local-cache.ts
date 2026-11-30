import "fake-indexeddb/auto";
import { hashKey, QueryClient, type QueryKey } from "@tanstack/react-query";
import { activePersister, scopePersistentLocalCache } from "../lib/persistent-local-cache";

const TEST_PAGE = { build: "test", userId: "test-user", organizationId: "test-organization" };

function testPersister() {
  scopePersistentLocalCache(TEST_PAGE);
  const persister = activePersister();
  if (!persister) throw new Error("the persistent local cache needs a window");
  return persister;
}

/**
 * Scopes the persistent local cache to a test page and stores the given
 * results under it, as a query with that key that fetched them would. Await
 * `clearPersistentLocalCache` after each test.
 */
export async function seedPersistentLocalCache(entries: [QueryKey, unknown][] = []): Promise<void> {
  const persister = testPersister();
  const queryClient = new QueryClient();
  for (const [queryKey, data] of entries) {
    queryClient.setQueryData(queryKey, data);
    await persister.persistQueryByKey(queryKey, queryClient);
  }
  queryClient.clear();
}

/** What a query of the test page with this key would start with: the stored result, or undefined. */
export function readPersistentLocalCache(queryKey: QueryKey): Promise<unknown> {
  return testPersister().retrieveQuery(hashKey(queryKey));
}

/**
 * What a query with this key would start with on the page as scoped now, by
 * the app's own guards: the stored result, or undefined without a scope.
 */
export async function readActivePersistentLocalCache(queryKey: QueryKey): Promise<unknown> {
  return activePersister()?.retrieveQuery(hashKey(queryKey));
}
