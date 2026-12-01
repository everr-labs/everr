// The persistent local cache: the last result a query fetched, kept in this
// browser so the next visit shows it while the real request runs. It is
// TanStack's per-query persister on IndexedDB. A query opts in with
// `persister: persistLocally`. This module decides whose cache it is, when a
// stored result is refreshed, and when the cache is emptied.
import {
  experimental_createQueryPersister,
  type PersistedQuery,
} from "@tanstack/query-persist-client-core";
import type {
  FetchQueryOptions,
  Query,
  QueryClient,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from "@tanstack/react-query";
import { clear, createStore, del, delMany, entries, get, set, type UseStore } from "idb-keyval";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// An IndexedDB that never answers must not hold a page: past this, a read
// counts as nothing stored and a write is dropped.
const STORAGE_TIMEOUT_MS = 1000;
const CHANNEL_NAME = "everr-persistent-local-cache";

type ScopePersister = ReturnType<typeof experimental_createQueryPersister<PersistedQuery>>;
type Scope = {
  persister: ScopePersister;
  // Stores what one request of `query` returned.
  keep: (query: Query, data: unknown) => Promise<void>;
  end: () => void;
};

// Undefined turns the cache off. It is never set on the server, where module
// state is shared by every request.
let active: Scope | undefined;
// One per scope, so scoping the page again on each navigation reuses it.
const scopes = new Map<string, Scope>();
let swept = false;

let idbStore: UseStore | undefined;
// Created on first use: importing the module must not open a database.
const store = () => (idbStore ??= createStore("everr-persistent-local-cache", "queries"));

// Every storage call goes through here. A blocked or missing IndexedDB fails,
// sometimes synchronously, and a stuck one never answers: each reads as
// nothing stored and drops the write.
async function safely<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), STORAGE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

let broadcast: BroadcastChannel | undefined;
// Tells the other tabs of this browser that the cache was emptied, so a
// request still running there cannot store its result after a sign-out.
function channel(): BroadcastChannel | undefined {
  if (!broadcast && typeof BroadcastChannel !== "undefined") {
    broadcast = new BroadcastChannel(CHANNEL_NAME);
    broadcast.onmessage = () => {
      endScopes();
      // A write this tab started before the message can land after the other
      // tab's clear. IndexedDB runs this clear after it.
      void safely(() => clear(store()), undefined);
    };
  }
  return broadcast;
}

// Turns the cache off and stops every request still running from storing its
// result: after a sign-out, nothing that the session fetched is kept.
function endScopes() {
  active = undefined;
  for (const scope of scopes.values()) scope.end();
  scopes.clear();
}

function createScope(page: { build: string; userId: string; organizationId: string }): Scope {
  let ended = false;
  const prefix = `everr:${page.userId}:${page.organizationId}:`;
  // Until the cache is cleared: after a sign-out, nothing is written.
  const write = async (key: string, value: PersistedQuery) => {
    if (!ended) await safely(() => set(key, value, store()), undefined);
  };
  // TanStack reads, expires and removes entries. It does not write them:
  // its write stores the query's state as it is when the write runs, which
  // can be a later request's result, of another organization after a switch.
  const persister = experimental_createQueryPersister<PersistedQuery>({
    storage: {
      getItem: (key) => safely(() => get<PersistedQuery>(key, store()), undefined),
      setItem: write,
      removeItem: (key) => safely(() => del(key, store()), undefined),
    },
    // IndexedDB keeps the query state as it is, so a Date stays a Date.
    serialize: (query) => query,
    deserialize: (query) => query,
    prefix,
    buster: page.build,
    maxAge: MAX_AGE_MS,
  });
  return {
    persister,
    // The entry TanStack's `retrieveQuery` reads.
    keep: (query, data) =>
      write(`${prefix}-${query.queryHash}`, {
        buster: page.build,
        queryHash: query.queryHash,
        queryKey: query.queryKey,
        state: {
          ...query.state,
          data,
          dataUpdatedAt: Date.now(),
          status: "success",
          fetchStatus: "idle",
          error: null,
        },
      }),
    end: () => {
      ended = true;
    },
  };
}

/**
 * Removes what any user or organization stored over a week ago, or with a
 * build other than `build`. TanStack's own clean-up only sees the scope it
 * belongs to, which would keep a deleted user's or a left organization's data
 * forever. Runs once per page load, when the page is first scoped.
 */
export async function sweepPersistentLocalCache(build: string): Promise<void> {
  const stored = await safely(() => entries<string, PersistedQuery>(store()), []);
  const now = Date.now();
  const expired = stored
    .filter(
      ([, query]) =>
        query?.buster !== build ||
        !query.state?.dataUpdatedAt ||
        now - query.state.dataUpdatedAt > MAX_AGE_MS,
    )
    .map(([key]) => key);
  if (expired.length > 0) await safely(() => delMany(expired, store()), undefined);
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
  channel();
  if (!page) {
    active = undefined;
    return;
  }
  const key = `${page.userId}:${page.organizationId}:${page.build}`;
  let scope = scopes.get(key);
  if (!scope) {
    scope = createScope(page);
    scopes.set(key, scope);
  }
  active = scope;
  if (!swept) {
    swept = true;
    void sweepPersistentLocalCache(page.build);
  }
}

/**
 * Removes every stored query of every user and organization, and turns the
 * cache off in every tab until a page is scoped again. For any end of a
 * session (sign-out, account deletion, a session that ended elsewhere): a
 * shared device must not keep tenant data. Await it before leaving the page.
 */
export async function clearPersistentLocalCache(): Promise<void> {
  endScopes();
  if (typeof window === "undefined") return;
  channel()?.postMessage("cleared");
  await safely(() => clear(store()), undefined);
}

// TanStack hands a persister the context it built for this `queryFn`,
// whatever its page param type.
function asPlainQueryFn<T, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above
  return queryFn as (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>;
}

/**
 * The `persister` of a query that keeps its last result in this browser, for
 * the user and organization of the page, for 7 days and until the next
 * deploy. A query with no data starts with the stored result, then always
 * fetches the current one, whatever its `staleTime`: a stored result can be
 * days old, and a reload is when the reader expects current data. Only what
 * the `queryFn` returns is stored. Without a scope (the server, the local
 * app, no organization) it only runs the `queryFn`.
 *
 * A loader that decides where to go from the result (a redirect) must not
 * act on a stored result: it reads with {@link fetchCurrentQuery} instead.
 */
export async function persistLocally<T, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
): Promise<T> {
  const run = asPlainQueryFn(queryFn);
  const scope = active;
  if (!scope) return run(context);
  if (query.state.data === undefined) {
    const restored = await scope.persister.retrieveQuery<T>(query.queryHash, (stored) => {
      // Runs after the restored result is on the query. As TanStack's own
      // restore: the stored update time, not now.
      query.setState({
        dataUpdatedAt: stored.state.dataUpdatedAt,
        errorUpdatedAt: stored.state.errorUpdatedAt,
      });
      // A new request, not this one. A failure shows on the query; it is not
      // an unhandled rejection.
      query.fetch().catch(() => {});
    });
    if (restored !== undefined) return restored;
  }
  return fetchAndKeep(run, context, query, scope);
}

async function fetchAndKeep<T, TQueryKey extends QueryKey>(
  run: (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
  scope: Scope,
): Promise<T> {
  // The request asks for the organization of the page when it starts. If the
  // page moved while the stored result was read, it is not this scope's.
  const forScope = active === scope;
  const startedAt = Date.now();
  const data = await run(context);
  // A request that started later and already answered has the newer result.
  if (forScope && query.state.dataUpdatedAt <= startedAt) void scope.keep(query, data);
  return data;
}

// The persister of `fetchCurrentQuery`: it never starts from the stored
// result, and stores what it fetches, as `persistLocally` does.
async function persistFetched<T, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
): Promise<T> {
  const run = asPlainQueryFn(queryFn);
  return active ? fetchAndKeep(run, context, query, active) : run(context);
}

/**
 * `fetchQuery` for a reader that must act on current data, such as a loader
 * that redirects from a list. Data already in the query cache counts as it
 * does for `fetchQuery`. A result stored in the browser does not: without
 * data in the cache, it fetches, then stores the result for the next visit.
 */
export function fetchCurrentQuery<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): Promise<TData> {
  return queryClient.fetchQuery<TQueryFnData, TError, TData, TQueryKey>({
    ...options,
    persister: persistFetched,
  });
}

/** The persister of the current scope. For the testing helpers only. */
export const activePersister = (): ScopePersister | undefined => active?.persister;
