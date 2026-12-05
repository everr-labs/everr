// The persistent local cache: the last result a query fetched, kept in this
// browser so the next visit shows it while the real request runs. A query opts
// in with `persister: localCache.persister(Schema)`, or
// `localCache.persisterAs(key, Schema)` when its own key changes on every
// visit. The schema checks a stored result when it is read back.

import { createQueryPersister } from "@opfs-lsm/tanstack-query";

export const localCache = createQueryPersister({ name: "everr-query-cache" });

// Where releases before this one kept their results, with idb-keyval.
const LEGACY_DB = "everr-persistent-local-cache";

/**
 * Sets who the stored data belongs to. The app calls it from the one place
 * that decides which organization the page shows. A new `build` discards what
 * another build stored. Undefined turns the cache off: queries fetch as if
 * nothing were stored. A no-op on the server.
 */
export function scopeLocalCache(
  page: { build: string; userId: string; organizationId: string } | undefined,
): void {
  localCache.scope(page && { version: page.build, owner: [page.userId, page.organizationId] });
  if (page && typeof indexedDB !== "undefined") indexedDB.deleteDatabase(LEGACY_DB);
}
