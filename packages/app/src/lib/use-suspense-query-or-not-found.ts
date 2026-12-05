import {
  type QueryKey,
  type UseSuspenseQueryOptions,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { isNotFound } from "@tanstack/react-router";

/**
 * `useSuspenseQuery` for a page that can start from a result kept in the
 * browser: when the refresh finds the document gone, the route shows its
 * not-found page instead of the kept result.
 */
export function useSuspenseQueryOrNotFound<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  options: UseSuspenseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
) {
  const query = useSuspenseQuery(options);
  if (isNotFound(query.error)) throw query.error;
  return query;
}
