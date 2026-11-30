// The only module allowed to import TanStack's `queryOptions` and
// `infiniteQueryOptions` (lint enforces it), so every query declares whether
// it reads the data the page shows.
import {
  type DefaultError,
  type InfiniteData,
  infiniteQueryOptions,
  type Query,
  type QueryFunction,
  type QueryKey,
  queryOptions,
  type UnusedSkipTokenInfiniteOptions,
  type UnusedSkipTokenOptions,
  useIsFetching,
} from "@tanstack/react-query";
import { lastKnownParts, type Persist } from "./persistent-local-cache";

/** Whether `query` was built with {@link dataQueryOptions} or its infinite form. */
export const isDataQuery = (query: Query) => query.meta?.data === true;

/**
 * A query that reads what the page shows: the telemetry or CI data the time
 * range or a refresh changes. Refresh refetches only these, and the Refresh
 * button spins while one loads.
 *
 * `persist` works as on {@link appQueryOptions}. Keep it for a summary that
 * moves slowly, such as which signals have data, never for the rows or charts
 * a page shows.
 */
export function dataQueryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(options: PersistableQueryOptions<TQueryFnData, TError, TData, TQueryKey>) {
  const persisted = withPersist(options);
  return queryOptions({ ...persisted, meta: { ...persisted.meta, data: true } });
}

/** The infinite form of {@link dataQueryOptions}. */
export function dataInfiniteQueryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(options: UnusedSkipTokenInfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>) {
  return infiniteQueryOptions({ ...options, meta: { ...options.meta, data: true } });
}

type PersistableQueryOptions<
  TQueryFnData,
  TError,
  TData,
  TQueryKey extends QueryKey,
> = UnusedSkipTokenOptions<TQueryFnData, TError, TData, TQueryKey> &
  (
    | { persist?: undefined }
    | {
        /** Keeps the last fetched result in this browser. See {@link Persist}. */
        persist: Persist<TQueryFnData> | undefined;
        queryFn: QueryFunction<TQueryFnData, TQueryKey>;
        // `persist` owns the initial data, and a polled query is a live
        // value, not something to remember.
        initialData?: never;
        initialDataUpdatedAt?: never;
        refetchInterval?: never;
      }
  );

/**
 * A query for the app's own state rather than the data the page shows: the
 * session, settings, API keys, dashboard and runbook definitions, filter
 * value lists. Refresh leaves it alone.
 *
 * With `persist`, its last fetched result is kept in this browser for the user
 * and organization of the page, for 7 days and until the next deploy. After a
 * reload, in a new tab or on the next visit, the query starts with that
 * result and fetches the real one, whatever its `staleTime` is. Only what the
 * `queryFn` returns is stored, never what `setQueryData` wrote. The data must
 * be JSON. Without a page scope (no organization, the server, the local app)
 * `persist` does nothing.
 */
export function appQueryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(options: PersistableQueryOptions<TQueryFnData, TError, TData, TQueryKey>) {
  return queryOptions(withPersist(options));
}

function withPersist<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  options: PersistableQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): UnusedSkipTokenOptions<TQueryFnData, TError, TData, TQueryKey> {
  const { persist, ...rest } = options;
  // The type requires a queryFn with `persist`. The check tells the compiler so.
  if (!persist || !rest.queryFn) return rest;
  return { ...rest, ...lastKnownParts(persist, rest.queryKey, rest.queryFn, rest.staleTime) };
}

/** The infinite form of {@link appQueryOptions}. */
export const appInfiniteQueryOptions = infiniteQueryOptions;

/** Whether any data query is loading, whatever started it. */
export function useIsFetchingData(): boolean {
  return useIsFetching({ predicate: isDataQuery }) > 0;
}
