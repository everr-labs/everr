import { Spinner } from "@everr/ui/components/spinner";
import { RetryError } from "@everr/ui/components/retry-error";
import {
  virtuosoInitialItemCount,
  virtuosoScrollAreaComponents,
} from "@everr/ui/components/scroll-area";
import { raggedWidth, Skeleton, SkeletonLine } from "@everr/ui/components/skeleton";
import { type ReactNode, useCallback, useMemo } from "react";
import { Virtuoso } from "react-virtuoso";
import type { ErrorIssueSummary } from "../data/types";
import { showingAll } from "../../filters/ui/no-results";
import { RefreshError } from "../../filters/ui/refresh-error";
import { useLoadMoreSentinel } from "../../shell/use-load-more-sentinel";
import { useOwnScrollPosition } from "../../shell/use-own-scroll-position";
import { ErrorIssueRow, type RenderErrorIssueLink } from "./error-issue-row";
import { errorTrendPeak } from "./error-trend";

const VIRTUOSO_OVERSCAN = 600;

export function ErrorIssueList({
  issues,
  isPending,
  isError,
  error,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  empty,
  renderIssueLink,
  lastOpenedFingerprint,
}: {
  issues: ErrorIssueSummary[];
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  onRetry: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  /** What shows when nothing matches. */
  empty: ReactNode;
  renderIssueLink: RenderErrorIssueLink;
  lastOpenedFingerprint?: string;
}) {
  const ownScroll = useOwnScrollPosition();

  const loadMoreSentinel = useLoadMoreSentinel(
    hasNextPage && !isFetchingNextPage && !isError,
    issues.length,
    onLoadMore,
  );

  // One scale for every trend in the list, so a shade means the same count in
  // each row. It grows as more pages load.
  const trendPeak = useMemo(() => errorTrendPeak(issues.map((issue) => issue.trend)), [issues]);

  const itemContent = useCallback(
    (_index: number, issue: ErrorIssueSummary) => (
      <ErrorIssueRow
        issue={issue}
        trendPeak={trendPeak}
        renderIssueLink={renderIssueLink}
        lastOpened={issue.fingerprint === lastOpenedFingerprint}
      />
    ),
    [renderIssueLink, trendPeak, lastOpenedFingerprint],
  );

  if (isPending) return <ListSkeleton />;
  // With rows loaded, a failed refresh shows above them instead (RefreshError).
  if (isError && issues.length === 0) {
    return (
      <RetryError
        title="Failed to load errors"
        message={error?.message ?? "Unknown error"}
        onRetry={onRetry}
      />
    );
  }
  if (issues.length === 0) return empty;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ListHeader />
      {isError && <RefreshError noun="errors" onRetry={onRetry} />}
      <Virtuoso
        className="min-h-0 min-w-0 flex-1"
        scrollerRef={ownScroll}
        data={issues}
        initialItemCount={virtuosoInitialItemCount(issues.length)}
        increaseViewportBy={VIRTUOSO_OVERSCAN}
        components={listComponents}
        context={{
          count: issues.length,
          hasNextPage,
          isFetchingNextPage,
          sentinelRef: loadMoreSentinel,
        }}
        computeItemKey={(_, issue) => issue.fingerprint}
        itemContent={itemContent}
      />
    </div>
  );
}

type ListFooterContext = {
  count: number;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  sentinelRef: (element: HTMLElement | null) => void;
};

function ListFooter({
  context: { count, hasNextPage, isFetchingNextPage, sentinelRef },
}: {
  context: ListFooterContext;
}) {
  return (
    <div
      ref={sentinelRef}
      className="text-muted-foreground flex h-10 items-center justify-center px-3 text-xs"
    >
      {isFetchingNextPage ? (
        <span className="flex items-center gap-2">
          <Spinner className="size-3" />
          Loading more errors
        </span>
      ) : hasNextPage ? (
        <span>Showing {count.toLocaleString()} errors</span>
      ) : (
        <span>{showingAll(count, "error")}</span>
      )}
    </div>
  );
}

const listComponents = { ...virtuosoScrollAreaComponents, Footer: ListFooter };

function ListHeader() {
  return (
    <div className="text-muted-foreground bg-background flex items-center gap-2 border-b px-3 py-1.5 text-xs font-medium">
      <span className="min-w-0 flex-1">Error</span>
      <span className="hidden w-28 shrink-0 md:inline">Service</span>
      <span className="hidden w-24 shrink-0 lg:inline">Trend</span>
      <span className="w-24 shrink-0 text-right">Occurrences</span>
      <span className="hidden w-20 shrink-0 text-right lg:inline">Last seen</span>
    </div>
  );
}

/** About a tall screen of rows. No more: every bar repaints its shimmer each frame. */
const SKELETON_ROW_COUNT = 36;

// Built from `ErrorIssueRow`'s own cells and 20px trend box, so nothing moves
// when the issues land.
function ListSkeleton() {
  return (
    <div aria-hidden className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ListHeader />
      {Array.from({ length: SKELETON_ROW_COUNT }, (_, index) => (
        <div
          key={index}
          className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm leading-tight"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SkeletonLine className="shrink-0">
              <Skeleton
                className="h-3 rounded-sm"
                style={{ width: raggedWidth(index, 5, 9, "rem") }}
              />
            </SkeletonLine>
            <SkeletonLine className="min-w-0">
              <Skeleton
                className="h-3 max-w-full rounded-sm"
                style={{ width: raggedWidth(index + 3, 6, 11, "rem") }}
              />
            </SkeletonLine>
          </div>
          <div className="hidden w-28 shrink-0 items-center gap-1.5 text-xs md:flex">
            <Skeleton className="size-2 shrink-0 rounded-full" />
            <SkeletonLine>
              <Skeleton className="h-3 w-20 rounded-sm" />
            </SkeletonLine>
          </div>
          <div className="hidden h-5 w-24 shrink-0 items-center lg:flex">
            <Skeleton className="h-3 w-full rounded-sm" />
          </div>
          <SkeletonLine className="w-24 shrink-0 justify-end">
            <Skeleton className="h-3 w-8 rounded-sm" />
          </SkeletonLine>
          <SkeletonLine className="hidden w-20 shrink-0 justify-end text-xs lg:flex">
            <Skeleton className="h-3 w-14 rounded-sm" />
          </SkeletonLine>
        </div>
      ))}
    </div>
  );
}
