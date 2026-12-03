// The persistent local cache: the last result a query fetched, kept in this
// browser so the next visit shows it while the real request runs. Results are
// documents of one @opfs-lsm/docstore collection, shared by every tab. A query
// opts in with `persister: persistLocally`, or `persistLocallyAs(key)` when its
// own key changes on every visit. This module decides whose cache it is, when
// a stored result is refreshed, and when the cache is emptied.

import type { Db } from "@opfs-lsm/kv";
import {
  type FetchQueryOptions,
  hashKey,
  notifyManager,
  type Query,
  type QueryClient,
  type QueryFunction,
  type QueryFunctionContext,
  type QueryKey,
} from "@tanstack/react-query";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// A store that never answers must not hold a page: past this, a read counts
// as nothing stored and a write is dropped.
const STORAGE_TIMEOUT_MS = 1000;
const CHANNEL_NAME = "everr-persistent-local-cache";
const DB_NAME = "everr-persistent-local-cache";

type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7];

/**
 * What a persisted query may return: what JSON gives back as it was. A Date,
 * Map, Set or class instance would come back as something else. Checked to
 * eight levels deep, past which a recursive type (a document tree) passes.
 */
export type JsonSafe<T, D extends number = 8> = [D] extends [never]
  ? T
  : {
      [K in keyof T]: T[K] extends
        | Date
        | Map<unknown, unknown>
        | Set<unknown>
        | bigint
        | symbol
        | ((...args: never[]) => unknown)
        ? never
        : JsonSafe<T[K], Depth[D]>;
    };

type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json | undefined };

type StoredResult = { id: string; build: string; storedAt: number; data: Json };

async function openResults(db: Db) {
  const { collection, defineSchema, openDocStore } = await import("@opfs-lsm/docstore");
  const schema = defineSchema({
    version: 1,
    collections: {
      results: collection<StoredResult>().index("byBuild", "build").index("byStoredAt", "storedAt"),
    },
  });
  const results = (await openDocStore(db, schema)).collection("results");
  db.onStorageFull(async () => {
    if ((await results.queryIds({ limit: 1 })).ids.length > 0) await results.clear();
  });
  return results;
}

type Results = Awaited<ReturnType<typeof openResults>>;

const openBrowserDb = async (): Promise<Db> =>
  (await import("@opfs-lsm/kv")).openDb({ name: DB_NAME });
let openDb: () => Promise<Db> = openBrowserDb;
let opened: Promise<Results> | undefined;
// Opened on first use: importing the module must not load the store.
const store = () => (opened ??= openDb().then(openResults));

// Every storage call goes through here. A store that fails to open or to
// answer reads as nothing stored and drops the write.
async function safely<T>(operation: (results: Results) => Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      store().then(operation),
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

// A persist key can hold a panel's whole SQL, over the store's id limit.
async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type Scope = {
  read: (slot: string) => Promise<StoredResult | undefined>;
  // Stores what one request returned.
  keep: (slot: string, data: unknown) => Promise<void>;
  forget: (slot: string) => Promise<void>;
  end: () => void;
};

// Undefined turns the cache off. It is never set on the server, where module
// state is shared by every request.
let active: Scope | undefined;
// One per scope, so scoping the page again on each navigation reuses it.
const scopes = new Map<string, Scope>();
let swept = false;

const writing = new Set<Promise<unknown>>();

async function clearStore() {
  await safely(() => Promise.allSettled(writing), []);
  await safely((results) => results.clear(), undefined);
}

let broadcast: BroadcastChannel | undefined;
// Tells the other tabs of this browser that the cache was emptied, so a
// request still running there cannot store its result after a sign-out.
function channel(): BroadcastChannel | undefined {
  if (!broadcast && typeof BroadcastChannel !== "undefined") {
    broadcast = new BroadcastChannel(CHANNEL_NAME);
    broadcast.onmessage = () => {
      endScopes();
      void clearStore();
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
  const prefix = `${page.userId}:${page.organizationId}:`;
  const idOf = async (slot: string) => prefix + (await digest(slot));
  return {
    read: async (slot) => {
      const id = await idOf(slot);
      const stored = await safely((results) => results.get(id), undefined);
      const fresh = stored?.build === page.build && Date.now() - stored.storedAt <= MAX_AGE_MS;
      return fresh ? stored : undefined;
    },
    // Until the cache is cleared: after a sign-out, nothing is written.
    keep: async (slot, data) => {
      const id = await idOf(slot);
      if (ended) return;
      // oxlint-disable-next-line typescript/consistent-type-assertions -- `JsonSafe` on the persisters' result types makes it JSON
      const doc: StoredResult = { id, build: page.build, storedAt: Date.now(), data: data as Json };
      const put = store().then((results) => results.put(doc));
      writing.add(put);
      void put.finally(() => writing.delete(put)).catch(() => {});
      await safely(() => put, undefined);
    },
    forget: async (slot) => {
      const id = await idOf(slot);
      await safely((results) => results.delete(id), false);
    },
    end: () => {
      ended = true;
    },
  };
}

/**
 * Removes what any user or organization stored over a week ago, or with a
 * build other than `build`, through the store's indexes. Keeps a deleted
 * user's or a left organization's data from staying forever. Runs once per
 * page load, when the page is first scoped.
 */
export async function sweepPersistentLocalCache(build: string): Promise<void> {
  await safely(async (results) => {
    const [older, newer, expired] = await Promise.all([
      results.queryIds({ index: "byBuild", lt: build }),
      results.queryIds({ index: "byBuild", gt: build }),
      results.queryIds({ index: "byStoredAt", lt: Date.now() - MAX_AGE_MS }),
    ]);
    const ids = [...new Set([...older.ids, ...newer.ids, ...expired.ids])];
    if (ids.length > 0) await results.deleteMany(ids);
  }, undefined);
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
  await clearStore();
}

// TanStack hands a persister the context it built for this `queryFn`,
// whatever its page param type.
function asPlainQueryFn<T, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above
  return queryFn as (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>;
}

const started = new WeakMap<Query, Promise<unknown>>();

async function persistUnder<T, TQueryKey extends QueryKey>(
  slot: string,
  run: (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
): Promise<T> {
  const scope = active;
  if (!scope) return run(context);
  const pending = started.get(query);
  if (pending) {
    started.delete(query);
    // oxlint-disable-next-line typescript/consistent-type-assertions -- started by this query's own fetch
    return pending as Promise<T>;
  }
  const request = fetchAndKeep(slot, run, context, query, scope);
  if (query.state.data !== undefined) return request;
  // Only an answer beats the stored result. A failure waits for it, so the
  // page still shows the stored result next to the error.
  const answered = request.then(
    () => undefined,
    () => new Promise<undefined>(() => {}),
  );
  const stored = await Promise.race([scope.read(slot), answered]);
  if (!stored) return request;
  request.catch(() => {});
  started.set(query, request);
  // After the restored result is on the query, as TanStack's own restore: the
  // stored update time, not now.
  notifyManager.schedule(() => {
    query.setState({ dataUpdatedAt: stored.storedAt });
    query.fetch().catch(() => {});
  });
  // oxlint-disable-next-line typescript/consistent-type-assertions -- stored by a query with this persist key
  return stored.data as T;
}

async function fetchAndKeep<T, TQueryKey extends QueryKey>(
  slot: string,
  run: (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
  scope: Scope,
): Promise<T> {
  const startedAt = Date.now();
  let data: T;
  try {
    data = await run(context);
  } catch (error) {
    const failed = !context.signal.aborted;
    if (failed) void scope.forget(slot);
    throw error;
  }
  // A request that started later and already answered has the newer result.
  if (query.state.dataUpdatedAt <= startedAt) void scope.keep(slot, data);
  return data;
}

/**
 * The `persister` of a query that keeps its last result in this browser, for
 * the user and organization of the page, for 7 days and until the next
 * deploy. A query with no data starts with the stored result, then always
 * fetches the current one, whatever its `staleTime`: a stored result can be
 * days old, and a reload is when the reader expects current data. Only what
 * the `queryFn` returns is stored, and it must be JSON. A request that fails
 * removes the stored result. Without a scope (the
 * server, the local app, no organization) it only runs the `queryFn`.
 *
 * A loader that decides where to go from the result (a redirect) must not
 * act on a stored result: it reads with {@link fetchCurrentQuery} instead.
 */
export function persistLocally<T extends JsonSafe<T>, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
): Promise<T> {
  return persistUnder(query.queryHash, asPlainQueryFn(queryFn), context, query);
}

/**
 * {@link persistLocally} under `key` instead of the query's own key, for a
 * query whose key changes on every visit, such as a panel keyed by the
 * instant its relative range was read at. `key` names what the result shows
 * (the panel and its relative range), so the next visit starts from the last
 * result, then fetches its own.
 */
export function persistLocallyAs(key: QueryKey) {
  const slot = hashKey(key);
  return <T extends JsonSafe<T>, TQueryKey extends QueryKey, TPageParam>(
    queryFn: QueryFunction<T, TQueryKey, TPageParam>,
    context: QueryFunctionContext<TQueryKey>,
    query: Query,
  ): Promise<T> => persistUnder(slot, asPlainQueryFn(queryFn), context, query);
}

// The persister of `fetchCurrentQuery`: it never starts from the stored
// result, and stores what it fetches, as `persistLocally` does.
async function persistFetched<T, TQueryKey extends QueryKey, TPageParam>(
  queryFn: QueryFunction<T, TQueryKey, TPageParam>,
  context: QueryFunctionContext<TQueryKey>,
  query: Query,
): Promise<T> {
  const run = asPlainQueryFn(queryFn);
  return active ? fetchAndKeep(query.queryHash, run, context, query, active) : run(context);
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

export const persistentLocalCacheForTests = {
  useDb(open: () => Promise<Db>) {
    openDb = open;
    opened = undefined;
    writing.clear();
  },
  read: async (key: QueryKey): Promise<unknown> => (await active?.read(hashKey(key)))?.data,
  write: async (key: QueryKey, data: unknown): Promise<void> => active?.keep(hashKey(key), data),
  isScoped: (): boolean => active !== undefined,
  storedIds: (): Promise<string[]> =>
    safely(async (results) => (await results.queryIds({})).ids, []),
};
