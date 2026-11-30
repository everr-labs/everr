// The persistent local cache: the last result a query fetched, kept in this
// browser so the next visit shows it while the real request runs. It is
// TanStack's per-query persister on IndexedDB. A query opts in with
// `persister: persistLocally`. This module only decides whose cache it is.
import {
  experimental_createQueryPersister,
  type PersistedQuery,
} from "@tanstack/query-persist-client-core";
import type { Query, QueryFunction, QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import { clear, createStore, del, entries, get, set, type UseStore } from "idb-keyval";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type ScopePersister = ReturnType<typeof experimental_createQueryPersister<PersistedQuery>>;

// Undefined turns the cache off. It is never set on the server, where module
// state is shared by every request.
let active: { scope: string; persister: ScopePersister } | undefined;
// One per scope, so scoping the page again on each navigation reuses it.
const persisters = new Map<string, ScopePersister>();

let idbStore: UseStore | undefined;
// Created on first use: importing the module must not open a database.
const store = () => (idbStore ??= createStore("everr-persistent-local-cache", "queries"));

// A blocked or missing IndexedDB fails, sometimes synchronously. Every storage
// call goes through here, so a failure reads as nothing stored and drops writes.
async function safely<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await operation();
  } catch {
    return fallback;
  }
}

function createScopePersister(
  scope: string,
  page: { build: string; userId: string; organizationId: string },
) {
  return experimental_createQueryPersister<PersistedQuery>({
    storage: {
      getItem: (key) => safely(() => get<PersistedQuery>(key, store()), undefined),
      // Only while its scope is active: a request that ends after the page
      // moved to another organization, or after sign-out, is not kept.
      setItem: (key, value) =>
        active?.scope === scope ? safely(() => set(key, value, store()), undefined) : undefined,
      removeItem: (key) => safely(() => del(key, store()), undefined),
      entries: () => safely(() => entries<string, PersistedQuery>(store()), []),
    },
    // IndexedDB keeps the query state as it is, so a Date stays a Date.
    serialize: (query) => query,
    deserialize: (query) => query,
    prefix: `everr:${page.userId}:${page.organizationId}:`,
    buster: page.build,
    maxAge: MAX_AGE_MS,
  });
}

/**
 * Sets who the stored data belongs to. The app calls it from the one place
 * that decides which organization the page shows. A new `build` discards what
 * another build stored. Undefined turns the cache off: queries fetch as if
 * nothing were stored. A no-op on the server.
 */
export function scopePersistentLocalCache(
  page: { build: string; userId: string; organizationId: string } | undefined,
): void {
  if (typeof window === "undefined") return;
  if (!page) {
    active = undefined;
    return;
  }
  const scope = `${page.userId}:${page.organizationId}:${page.build}`;
  let persister = persisters.get(scope);
  if (!persister) {
    persister = createScopePersister(scope, page);
    persisters.set(scope, persister);
    // Drops what this user and organization stored over a week ago, or with another build.
    void persister.persisterGc();
  }
  active = { scope, persister };
}

/**
 * Removes every stored query of every user and organization, and turns the
 * cache off until a page is scoped again. For sign-out: a shared device must
 * not keep tenant data. Await it before leaving the page.
 */
export async function clearPersistentLocalCache(): Promise<void> {
  active = undefined;
  if (typeof window === "undefined") return;
  await safely(() => clear(store()), undefined);
}

/**
 * The `persister` of a query that keeps its last result in this browser, for
 * the user and organization of the page, for 7 days and until the next
 * deploy. A query with no data starts with the stored result, then refetches
 * it if it is stale. Only what the `queryFn` returns is stored. Without a
 * scope (the server, the local app, no organization) it only runs the
 * `queryFn`.
 */
export function persistLocally<T, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
): T | Promise<T> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- TanStack calls a persister with the context it built for this queryFn, whatever its page param type.
  const run = queryFn as (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>;
  return active ? active.persister.persisterFn(run, context, query) : run(context);
}

/** The persister of the current scope. For the testing helpers only. */
export const activePersister = (): ScopePersister | undefined => active?.persister;
