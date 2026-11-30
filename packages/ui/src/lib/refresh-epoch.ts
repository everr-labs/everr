import { type Query, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { getRefreshIntervalMs } from "../components/refresh-picker";
import { isDataQuery } from "./query-options";

let epoch = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function useRefreshEpoch(): number {
  return useSyncExternalStore(
    subscribe,
    () => epoch,
    () => 0,
  );
}

/**
 * The time a page reads its relative range at, taken when `key` changes or
 * the page refreshes, never on a render alone, so charts move on when the
 * viewer changes them or refreshes, not because they drew again. `epoch`
 * counts the refreshes.
 */
export function useRefreshInstant(key: string): { at: number; epoch: number } {
  const current = useRefreshEpoch();
  const full = `${key}\u0000${current}`;
  const [instant, setInstant] = useState(() => ({ key: full, at: Date.now() }));
  if (instant.key !== full) {
    // Storing what changed since the previous render, as React recommends over
    // an effect. The clock is read in the updater, which runs on every change:
    // read in render, it would be one value the compiler is free to keep.
    // React renders again with the new instant before anything commits.
    setInstant(() => ({ key: full, at: Date.now() }));
  }
  return { at: instant.at, epoch: current };
}

const isRefreshKeyed = (query: Query) => query.meta?.refreshKeyed === true;

/**
 * Options for a query whose key holds a range read at a refresh instant. A
 * refresh gives it a new key, so it is never refetched under the old one, and
 * the old entry is only kept briefly as nothing can read it again.
 */
export const REFRESH_KEYED = {
  meta: { refreshKeyed: true },
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: 60_000,
} as const;

/**
 * Refreshes the page's data: moves its charts to a new instant, then refetches
 * the other data queries. App state, such as the session or a dashboard's
 * definition, is left alone. Charts refetch through their new key, so
 * invalidating them too would fetch them twice.
 */
export function refreshPage(queryClient: QueryClient): void {
  epoch += 1;
  for (const listener of listeners) listener();
  void queryClient.invalidateQueries({
    predicate: (query) => isDataQuery(query) && !isRefreshKeyed(query),
  });
}

/**
 * Refreshes the page's data every `refresh` interval while one is picked.
 * A hidden tab skips its refreshes and catches up with one when it is shown
 * again, so a background tab doesn't keep querying. Any refresh, including
 * the catch-up and the Refresh button, restarts the interval, so the next one
 * comes a full interval later instead of right after it.
 * Returns what the Refresh button does, the same refresh once.
 */
export function usePageRefresh(refresh: string): () => void {
  const queryClient = useQueryClient();
  const ms = getRefreshIntervalMs(refresh);
  const refreshNow = useEffectEvent(() => refreshPage(queryClient));
  useEffect(() => {
    if (!ms) return;
    let missed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const restart = () => {
      missed = false;
      clearInterval(timer);
      timer = setInterval(() => {
        if (document.hidden) missed = true;
        else refreshNow();
      }, ms);
    };
    const onVisibilityChange = () => {
      if (!document.hidden && missed) refreshNow();
    };
    restart();
    const unsubscribe = subscribe(restart);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [ms]);
  return () => refreshPage(queryClient);
}
