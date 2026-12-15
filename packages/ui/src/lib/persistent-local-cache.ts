import { createQueryPersister } from "@opfs-lsm/tanstack-query";

const persister = createQueryPersister({
  name: "everr-query-cache",
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
});

const STORED_MEANING_VERSION = "1";

export const localCache = {
  ...persister,
  /**
   * Sets who the stored data belongs to. Undefined turns the cache off:
   * queries fetch as if nothing were stored. A no-op on the server.
   */
  scope(page: { userId: string; organizationId: string } | undefined): void {
    const relativeRangeTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    persister.scope(
      page && {
        version: STORED_MEANING_VERSION,
        owner: [page.userId, page.organizationId, relativeRangeTimeZone],
      },
    );
  },
};

const LEGACY_IDB_KEYVAL_DATABASE = "everr-persistent-local-cache";
// A browser that blocks storage throws here; the cache itself copes.
try {
  if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase(LEGACY_IDB_KEYVAL_DATABASE);
} catch {}
