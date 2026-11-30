import {
  type QueryKey,
  type UseQueryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

/**
 * Trigger props that start a dropdown's query when the pointer reaches the
 * trigger or it takes focus, but only when the dropdown would open with
 * nothing to show. Pass the options the dropdown opens with: a list in the
 * query cache or a placeholder counts as something to show, and then the
 * dropdown fetches on open instead. With a persister, the prefetch reads the
 * stored list first and requests a fresh one only if it is stale.
 */
export function usePrefetchOnIntent<TQueryFnData, TData, TQueryKey extends QueryKey>(
  options: UseQueryOptions<TQueryFnData, Error, TData, TQueryKey>,
  enabled = true,
) {
  const queryClient = useQueryClient();
  const { data } = useQuery({ ...options, enabled: false });
  const prefetch = () => {
    if (!enabled || data !== undefined) return;
    const { queryKey, queryFn, persister } = options;
    void queryClient.prefetchQuery({ queryKey, queryFn, persister });
  };
  return { onPointerEnter: prefetch, onFocus: prefetch };
}
