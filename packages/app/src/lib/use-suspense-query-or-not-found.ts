import {
  type EnsureQueryDataOptions,
  type QueryClient,
  type QueryKey,
  type UseSuspenseQueryOptions,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { isNotFound } from "@tanstack/react-router";

/**
 * `useSuspenseQuery` for a page that can start from a result kept in the
 * browser: when the refresh finds the document gone, the route shows its
 * not-found page instead of the kept result. Its route's loader must use
 * `ensureCurrentQueryData` with `staleReloadMode: "blocking"`: a revisit
 * otherwise renders before the loader refetches, and the not-found page stays
 * after the document is back.
 */
export function useSuspenseQueryOrNotFound<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  options: UseSuspenseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
) {
  const query = useSuspenseQuery(options);
  if (isNotFound(query.error)) throw query.error;
  return query;
}

/**
 * `ensureQueryData` for a route loader whose query can start from a result kept
 * in the browser. When the last refresh failed, such as a kept document the
 * server no longer had, the query still holds the kept result, so this fetches
 * instead of handing it back.
 */
export function ensureCurrentQueryData<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  queryClient: QueryClient,
  options: EnsureQueryDataOptions<TQueryFnData, TError, TData, TQueryKey>,
): Promise<TData> {
  return queryClient.getQueryState(options.queryKey)?.status === "error"
    ? queryClient.fetchQuery({ ...options, staleTime: 0 })
    : queryClient.ensureQueryData(options);
}
