import { type QueryFunction, type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";

/**
 * Trigger props that start a dropdown's query when the pointer reaches the
 * trigger or it takes focus, but only when the dropdown would open with
 * nothing to show. Pass the options the dropdown opens with: a list in the
 * query cache or a placeholder (such as the last known list) counts as
 * something to show, and then the dropdown fetches on open instead.
 */
export function usePrefetchOnIntent<TData>(
  options: { queryKey: QueryKey; queryFn: QueryFunction<TData> },
  enabled = true,
) {
  const queryClient = useQueryClient();
  const { data } = useQuery({ ...options, enabled: false });
  const prefetch = () => {
    if (!enabled || data !== undefined) return;
    void queryClient.prefetchQuery({ queryKey: options.queryKey, queryFn: options.queryFn });
  };
  return { onPointerEnter: prefetch, onFocus: prefetch };
}
