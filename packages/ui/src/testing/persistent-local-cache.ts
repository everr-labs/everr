import "fake-indexeddb/auto";
import type { QueryKey } from "@tanstack/react-query";
import { z } from "zod";
import { localCache, scopeLocalCache } from "../lib/persistent-local-cache";

const TEST_PAGE = { build: "test", userId: "test-user", organizationId: "test-organization" };
const anything = z.unknown();

/**
 * Scopes the persistent local cache to a test page and stores the given
 * results under it, as a query with that key that fetched them would. Await
 * `localCache.clear()` after each test.
 */
export async function seedPersistentLocalCache(entries: [QueryKey, unknown][] = []): Promise<void> {
  scopeLocalCache(TEST_PAGE);
  for (const [queryKey, data] of entries) await localCache.set(queryKey, data);
}

/** What a query of the test page with this key would start with: the stored result, or undefined. */
export function readPersistentLocalCache(queryKey: QueryKey): Promise<unknown> {
  scopeLocalCache(TEST_PAGE);
  return localCache.get(queryKey, anything);
}

/**
 * What a query with this key would start with on the page as scoped now, by
 * the app's own guards: the stored result, or undefined without a scope.
 */
export function readActivePersistentLocalCache(queryKey: QueryKey): Promise<unknown> {
  return localCache.get(queryKey, anything);
}
