import { useEffect, useEffectEvent, useState } from "react";

// How far below the visible rows the next page starts loading.
const LOAD_AHEAD_PX = 600;

/**
 * Loads the next page when the element given the returned ref comes near the
 * bottom of its Virtuoso scroller. Render it in the list's Footer.
 *
 * Virtuoso's own `endReached` misses the end in two cases: when the initial
 * rows already include the last one (petyosi/react-virtuoso#961), and when the
 * loaded rows do not fill the scroller (petyosi/react-virtuoso#1059). A new
 * observer reports the current state at once, and one starts for every new
 * `rowCount`, so pages keep loading until the rows overflow the scroller. The
 * row count, not `enabled`, marks a new page: a page that loads fast lands in
 * the same render as its loading state, so `enabled` never shows as off.
 *
 * `enabled` is false while a page loads, when no page is left, and after a
 * failed load, which would otherwise retry for as long as the footer shows.
 */
export function useLoadMoreSentinel(enabled: boolean, rowCount: number, onLoadMore: () => void) {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const loadMore = useEffectEvent(onLoadMore);

  useEffect(() => {
    if (!enabled || !sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        // One page per observer: the next one starts once the page lands.
        observer.disconnect();
        loadMore();
      },
      {
        root: sentinel.closest("[data-virtuoso-scroller]"),
        rootMargin: `0px 0px ${LOAD_AHEAD_PX}px 0px`,
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, rowCount, sentinel]);

  return setSentinel;
}
