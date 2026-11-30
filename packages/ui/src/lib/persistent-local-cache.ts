// The persistent local cache: the last result a query fetched, kept in this
// browser so the next visit shows it at once while the real request runs. A
// query opts in with `persist` on `appQueryOptions`. This module owns the
// storage format, and nothing else reads or writes these items.
import {
  hashKey,
  type QueryClient,
  type QueryFunction,
  type QueryKey,
  type StaleTime,
  type StaleTimeFunction,
} from "@tanstack/react-query";

/** A value that survives JSON.stringify then JSON.parse unchanged. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json | undefined };

/**
 * How a query keeps its last fetched result in this browser.
 * - `true`: one entry per query key.
 * - `{ shared }`: one entry that every query naming the same `shared` key reads
 *   and writes, such as every time range of one list. Lists only: an empty
 *   list never replaces the entry.
 *
 * `never` for data that is not {@link Json}, which would come back from
 * storage as something else.
 */
export type Persist<TQueryFnData> = [TQueryFnData] extends [Json]
  ? true | ([TQueryFnData] extends [readonly unknown[]] ? { shared: QueryKey } : never)
  : never;

const STORAGE_PREFIX = "everr.plc.";
// Bump when the item layout below changes. Items of another format are never read.
const STORAGE_FORMAT = 1;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 200;
const MAX_TOTAL_CHARS = 1_000_000;
const MAX_ENTRY_CHARS = 200_000;

/**
 * Who the stored data belongs to, as the prefix of its storage keys:
 * `everr.plc.<format>:<build>:<userId>:<organizationId>:`. The entry key
 * follows it, and the item value is `<at>|<json>`, so eviction reads an age
 * without parsing the data.
 */
type Scope = `${typeof STORAGE_PREFIX}${string}`;

// Undefined turns the cache off. It is never set on the server, where module
// state is shared by every request.
let currentScope: Scope | undefined;

/**
 * Sets who the stored data belongs to. The app calls it from the one place
 * that decides which organization the page shows. Undefined turns the cache
 * off: nothing is read or written. A no-op on the server.
 */
export function scopePersistentLocalCache(
  page: { build: string; userId: string; organizationId: string } | undefined,
): void {
  if (typeof window === "undefined") return;
  currentScope = page
    ? `${STORAGE_PREFIX}${STORAGE_FORMAT}:${page.build}:${page.userId}:${page.organizationId}:`
    : undefined;
}

/**
 * Removes every stored entry of every scope and build, and turns the cache
 * off until a page is scoped again, so a request still in flight cannot put an
 * entry back. For sign-out: a shared device must not keep tenant data.
 */
export function clearPersistentLocalCache(): void {
  currentScope = undefined;
  if (typeof window === "undefined") return;
  try {
    for (const { key } of storedItems()) window.localStorage.removeItem(key);
  } catch {
    // Blocked storage has nothing of ours to clear.
  }
}

interface Entry<TData> {
  /** When the queryFn returned it. */
  at: number;
  data: TData;
}

// Never throws: blocked storage, a corrupt item and an expired one all read as nothing.
function readEntry<TData>(
  scope: Scope | undefined,
  entryKey: QueryKey,
  isShared: boolean,
): Entry<TData> | undefined {
  if (!scope) return undefined;
  try {
    const item = window.localStorage.getItem(scope + hashKey(entryKey));
    if (item === null) return undefined;
    const at = storedAt(item);
    if (Date.now() - at > MAX_AGE_MS) return undefined;
    const data = JSON.parse(item.slice(item.indexOf("|") + 1));
    // A shared entry is a list by its type. Other shapes are the build's to vouch for.
    if (isShared && !Array.isArray(data)) return undefined;
    return { at, data };
  } catch {
    return undefined;
  }
}

// Never throws: a result that cannot be stored is only not remembered.
function writeEntry(scope: Scope, entryKey: QueryKey, data: unknown): void {
  try {
    const json = JSON.stringify(data);
    if (json === undefined || json.length > MAX_ENTRY_CHARS) return;
    const key = scope + hashKey(entryKey);
    const item = `${Date.now()}|${json}`;
    try {
      window.localStorage.setItem(key, item);
    } catch {
      // Out of room: make some, then try once more.
      evict();
      window.localStorage.setItem(key, item);
    }
    evict();
  } catch {
    // Quota or privacy-mode failures only lose the stored copy.
  }
}

function storedAt(item: string): number {
  // The leading digits, up to the `|`.
  const at = Number.parseInt(item, 10);
  // An item this module cannot date counts as the oldest, so it is the first to go.
  return Number.isFinite(at) ? at : 0;
}

function storedItems(): { key: string; at: number; chars: number }[] {
  const { localStorage } = window;
  const items = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(STORAGE_PREFIX)) continue;
    const item = localStorage.getItem(key) ?? "";
    items.push({ key, at: storedAt(item), chars: key.length + item.length });
  }
  return items;
}

// Drops expired items, then the oldest ones over the entry and size limits.
// It counts every scope, build and format, so what another build left behind
// ages out the same way.
function evict(): void {
  const now = Date.now();
  let chars = 0;
  const newestFirst = storedItems().sort((a, b) => b.at - a.at);
  for (const [index, item] of newestFirst.entries()) {
    chars += item.chars;
    if (now - item.at > MAX_AGE_MS || index >= MAX_ENTRIES || chars > MAX_TOTAL_CHARS) {
      window.localStorage.removeItem(item.key);
    }
  }
}

// A `staleTime` on a query replaces the client's default, so a persisted query
// that sets none would lose that default. A fetch is the one place that sees
// both the query and its client, so it records the default here for the
// staleTime function to return once the data is fetched.
const clientStaleTimes = new WeakMap<object, StaleTime>();

function recordClientStaleTime(client: QueryClient, queryKey: QueryKey): void {
  const query = client.getQueryCache().get(hashKey(queryKey));
  const staleTime = client.getDefaultOptions().queries?.staleTime ?? 0;
  if (query) clientStaleTimes.set(query, resolveStaleTime(staleTime, query));
}

function resolveStaleTime<TQuery>(
  staleTime: StaleTime | ((query: TQuery) => StaleTime),
  query: TQuery,
): StaleTime {
  return typeof staleTime === "function" ? staleTime(query) : staleTime;
}

/** The TanStack options `persist` compiles into. */
interface LastKnownParts<TQueryFnData, TError, TQueryKey extends QueryKey> {
  initialData: () => TQueryFnData | undefined;
  initialDataUpdatedAt: () => number | undefined;
  queryFn: QueryFunction<TQueryFnData, TQueryKey>;
  staleTime: StaleTimeFunction<TQueryFnData, TError, TQueryFnData, TQueryKey>;
}

/**
 * Internal to @everr/ui (lint: only query-options.ts may import it). Compiles
 * `persist` into TanStack options for one query:
 * - the stored result is the query's initial data, so `useQuery`,
 *   `ensureQueryData` and every other way to build the query get it;
 * - only what the queryFn returns is stored, under the scope the request
 *   started in;
 * - a stored result is always stale, so the query fetches whatever its
 *   `staleTime` is. Once it has fetched, its own `staleTime` applies.
 */
export function lastKnownParts<TQueryFnData, TError, TQueryKey extends QueryKey>(
  persist: true | { shared: QueryKey },
  queryKey: TQueryKey,
  queryFn: QueryFunction<TQueryFnData, TQueryKey>,
  staleTime: StaleTimeFunction<TQueryFnData, TError, TQueryFnData, TQueryKey> | undefined,
): LastKnownParts<TQueryFnData, TError, TQueryKey> {
  const isShared = persist !== true;
  const entryKey = isShared ? persist.shared : queryKey;
  // TanStack reads `initialData` then `initialDataUpdatedAt`, in that order.
  let read: Entry<TQueryFnData> | undefined;
  return {
    initialData: () => {
      read = readEntry<TQueryFnData>(currentScope, entryKey, isShared);
      return read?.data;
    },
    initialDataUpdatedAt: () => read?.at,
    queryFn: async (context) => {
      // Captured before the request, which carries the same organization: a
      // result that arrives after the page moved to another one is not stored.
      const scope = currentScope;
      if (staleTime === undefined) recordClientStaleTime(context.client, queryKey);
      const data = await queryFn(context);
      // One empty range says nothing about the others that share the entry.
      const isEmptyList = isShared && Array.isArray(data) && data.length === 0;
      if (scope && scope === currentScope && !isEmptyList) writeEntry(scope, entryKey, data);
      return data;
    },
    staleTime: (query) =>
      query.state.dataUpdateCount === 0
        ? 0
        : resolveStaleTime(staleTime ?? clientStaleTimes.get(query) ?? 0, query),
  };
}
