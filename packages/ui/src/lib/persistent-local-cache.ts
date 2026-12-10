// The persistent local cache: the last result a query fetched, kept in this
// browser so the next visit shows it while the real request runs. A query opts
// in with `persister: localCache.persister(Schema)`. The schema checks a
// stored result when it is read back.

import { createQueryPersister } from "@opfs-lsm/tanstack-query";

export const localCache = createQueryPersister({
  name: "everr-query-cache",
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
});

// Stored results outlive deploys: each query's schema decides whether one
// still fits. Bump this only for a change no schema can see, such as a field
// that keeps its type but changes its meaning.
const CACHE_VERSION = "1";

// Where releases before this one kept their results, with idb-keyval.
const LEGACY_DB = "everr-persistent-local-cache";
let legacyDeleted = false;

/**
 * Sets who the stored data belongs to. The app calls it from the one place
 * that decides which organization the page shows. Undefined turns the cache
 * off: queries fetch as if nothing were stored. A no-op on the server.
 *
 * The viewer's time zone is part of the owner: relative ranges such as Today
 * resolve in it, so a result stored in another zone covers other hours.
 */
export function scopeLocalCache(
  page: { userId: string; organizationId: string } | undefined,
): void {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  localCache.scope(
    page && { version: CACHE_VERSION, owner: [page.userId, page.organizationId, timeZone] },
  );
  if (page && !legacyDeleted) {
    legacyDeleted = true;
    // A browser that blocks storage throws here; the cache itself copes.
    try {
      if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase(LEGACY_DB);
    } catch {}
  }
}
