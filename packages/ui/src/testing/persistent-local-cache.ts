import "fake-indexeddb/auto";
import { openHarnessDb } from "@opfs-lsm/kv/testing";
import type { QueryKey } from "@tanstack/react-query";
import {
  persistentLocalCacheForTests,
  scopePersistentLocalCache,
} from "../lib/persistent-local-cache";

// Under jsdom, fake-indexeddb returns Node's ArrayBuffer, not the page's, and
// kv checks the WAL rows it reads back with `instanceof`. A browser has one.
Object.defineProperty(ArrayBuffer, Symbol.hasInstance, {
  configurable: true,
  value: (value: unknown) => Object.prototype.toString.call(value) === "[object ArrayBuffer]",
});

const TEST_PAGE = { build: "test", userId: "test-user", organizationId: "test-organization" };

let databases = 0;
/**
 * Gives the persistent local cache a new empty in-memory store, as the
 * browser's would be. Each call is a fresh database, so tests share nothing.
 */
export function resetPersistentLocalCacheToMemory(): void {
  const name = `test-${++databases}`;
  persistentLocalCacheForTests.useDb(() => openHarnessDb({ name, forceMemory: true }));
}

resetPersistentLocalCacheToMemory();

/**
 * Scopes the persistent local cache to a test page and stores the given
 * results under it, as a query with that key that fetched them would. Await
 * `clearPersistentLocalCache` after each test.
 */
export async function seedPersistentLocalCache(entries: [QueryKey, unknown][] = []): Promise<void> {
  scopePersistentLocalCache(TEST_PAGE);
  for (const [queryKey, data] of entries) await persistentLocalCacheForTests.write(queryKey, data);
}

/** What a query of the test page with this key would start with: the stored result, or undefined. */
export function readPersistentLocalCache(queryKey: QueryKey): Promise<unknown> {
  scopePersistentLocalCache(TEST_PAGE);
  return persistentLocalCacheForTests.read(queryKey);
}

/**
 * What a query with this key would start with on the page as scoped now, by
 * the app's own guards: the stored result, or undefined without a scope.
 */
export function readActivePersistentLocalCache(queryKey: QueryKey): Promise<unknown> {
  return persistentLocalCacheForTests.read(queryKey);
}
