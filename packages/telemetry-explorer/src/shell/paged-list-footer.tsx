import { virtuosoScrollAreaComponents } from "@everr/ui/components/scroll-area";
import { Spinner } from "@everr/ui/components/spinner";
import { useEffect, useEffectEvent, useState } from "react";
import { showingAll } from "../filters/ui/no-results";

// How far below the visible rows the next page starts loading.
const LOAD_AHEAD_PX = 600;

/** What a paged list passes to Virtuoso's `context` for its footer. */
export type PagedListContext = {
  /** Singular, lower case: "trace". */
  noun: string;
  count: number;
  /** Every match, when the list knows it: "Showing 200 of 450 events". */
  totalCount?: number;
  hasMore: boolean;
  isLoadingMore: boolean;
  /** A failed load: no page loads on its own until a retry succeeds. */
  isError: boolean;
  onLoadMore: () => void;
};

/**
 * Loads the next page when the element given the returned ref comes near the
 * bottom of its Virtuoso scroller.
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
function useLoadMoreSentinel(enabled: boolean, rowCount: number, onLoadMore: () => void) {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const loadMore = useEffectEvent(onLoadMore);

  useEffect(() => {
    if (!enabled || !sentinel) return;
    // `disconnect()` keeps entries already queued, and the callback still runs
    // for them. Without this flag, an observer cleaned up by a failed load
    // could start one more page.
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        // One page per observer: the next one starts once the page lands.
        active = false;
        observer.disconnect();
        loadMore();
      },
      {
        root: sentinel.closest("[data-virtuoso-scroller]"),
        rootMargin: `0px 0px ${LOAD_AHEAD_PX}px 0px`,
      },
    );
    observer.observe(sentinel);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [enabled, rowCount, sentinel]);

  return setSentinel;
}

function PagedListFooter({ context }: { context: PagedListContext }) {
  const { noun, count, totalCount, hasMore, isLoadingMore, isError, onLoadMore } = context;
  const sentinelRef = useLoadMoreSentinel(hasMore && !isLoadingMore && !isError, count, onLoadMore);
  return (
    <div
      ref={sentinelRef}
      className="text-muted-foreground flex h-10 items-center justify-center px-3 text-xs"
    >
      {isLoadingMore ? (
        <span className="flex items-center gap-2">
          <Spinner className="size-3" />
          Loading more {noun}s
        </span>
      ) : hasMore ? (
        <span>
          Showing {count.toLocaleString()}
          {totalCount !== undefined ? ` of ${totalCount.toLocaleString()}` : ""} {noun}s
        </span>
      ) : (
        <span>{showingAll(count, noun)}</span>
      )}
    </div>
  );
}

/** Virtuoso components for a list that loads its rows a page at a time. */
export const pagedListComponents = {
  ...virtuosoScrollAreaComponents,
  Footer: PagedListFooter,
};
