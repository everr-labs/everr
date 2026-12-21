import { Spinner } from "@everr/ui/components/spinner";
import AnsiImport from "ansi-to-react";

// Handle CJS interop — Vite may double-wrap the default export
export const Ansi =
  typeof AnsiImport === "function"
    ? AnsiImport
    : // oxlint-disable-next-line typescript/consistent-type-assertions -- CJS/ESM interop: Vite may double-wrap ansi-to-react's default as { default: Component }, but TS types the import as the component itself.
      (AnsiImport as unknown as { default: typeof AnsiImport }).default;

import { LOG_LEVEL_META } from "@everr/telemetry-explorer/logs";
import { buttonVariants } from "@everr/ui/components/button";
import { virtuosoScrollAreaComponents } from "@everr/ui/components/scroll-area";
import { formatClock } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import type { LogEntry } from "#app/data/runs/schemas.ts";
import {
  computeVisibleLines,
  getMarkerClass,
  type MarkerType,
  parseLogs,
} from "#app/lib/log-parser.ts";

// The same level accent as a row of the Logs explorer, for GitHub's annotated lines.
const MARKER_ACCENT: Partial<Record<MarkerType, string>> = {
  error: LOG_LEVEL_META.error.dotClassName,
  warning: LOG_LEVEL_META.warning.dotClassName,
  notice: LOG_LEVEL_META.info.dotClassName,
};

function Accent({ type }: { type: MarkerType | undefined }) {
  const accent = type ? MARKER_ACCENT[type] : undefined;
  return accent ? (
    <span className={cn("absolute top-px bottom-px left-0 w-[3px]", accent)} />
  ) : null;
}

// Line number, then the time, as the Logs explorer puts its time first.
const TIME = "text-muted-foreground select-none pr-3 tabular-nums";
const ROW = "relative grid w-full items-start px-1 py-0.5 leading-4";

interface LogViewerProps {
  logs: LogEntry[];
  stepName?: string;
  onLoadPrevious?: () => void;
  onLoadNext?: () => void;
  isLoadingPrevious?: boolean;
  isLoadingNext?: boolean;
  /** Offset of the first log in the full dataset (for correct line numbering) */
  lineOffset?: number;
  /** Controls for the header, right-aligned, such as a link to the Logs explorer. */
  actions?: ReactNode;
  /** Whether to scroll to the bottom on initial load (false when anchored) */
  initialScrollToBottom?: boolean;
}

export function LogViewer({
  logs,
  stepName,
  onLoadPrevious,
  onLoadNext,
  isLoadingPrevious,
  isLoadingNext,
  lineOffset = 0,
  actions,
  initialScrollToBottom = true,
}: LogViewerProps) {
  const { lines, groups } = useMemo(() => parseLogs(logs), [logs]);

  const [anchoredLine, setAnchoredLine] = useState<number | null>(() => {
    const match = window.location.hash.match(/^#L(\d+)$/);
    return match ? Number(match[1]) : null;
  });

  const handleLineClick = useCallback((lineNumber: number, e: React.MouseEvent) => {
    e.preventDefault();
    const hash = `#L${lineNumber}`;
    window.history.replaceState(null, "", hash);
    setAnchoredLine(lineNumber);
  }, []);

  // Default all groups to collapsed
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(groups.map((g) => g.id)));

  const {
    visible: visibleLines,
    lineToGroup,
    groupsWithUniformTimestamps,
  } = useMemo(() => computeVisibleLines(lines, groups, collapsed), [lines, groups, collapsed]);

  const firstItemIndex = lineOffset;

  // Compute initial scroll target for anchor line
  const initialAnchorIndex = useMemo(() => {
    if (anchoredLine === null) return undefined;
    const logIndex = anchoredLine - 1 - lineOffset;
    const visibleIndex = visibleLines.findIndex((v) => v.index === logIndex);
    return visibleIndex >= 0 ? firstItemIndex + visibleIndex : undefined;
  }, [anchoredLine, lineOffset, visibleLines, firstItemIndex]);

  const toggleGroup = useCallback((groupId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  }, []);

  const expandAll = useCallback(() => setCollapsed(new Set()), []);
  const collapseAll = useCallback(() => setCollapsed(new Set(groups.map((g) => g.id))), [groups]);

  const renderLine = useCallback(
    (absoluteIndex: number) => {
      const entry = visibleLines[absoluteIndex - firstItemIndex];
      if (!entry) {
        return <div className={cn("grid whitespace-pre-wrap px-1 py-px")} />;
      }
      const { index, indentLevel, displayLine } = entry;
      const line = lines[index];
      const hasGroups = groups.length > 0;
      const lineNumber = displayLine + lineOffset;

      const group = line.isGroupStart ? groups.find((g) => g.startIndex === index) : null;

      const isAnchored = anchoredLine === lineNumber;

      const lineLink = (stopPropagation: boolean) => (
        <a
          href={`#L${lineNumber}`}
          onClick={(e) => {
            if (stopPropagation) e.stopPropagation();
            handleLineClick(lineNumber, e);
          }}
          className="text-muted-foreground hover:text-foreground pr-2 text-right select-none"
        >
          {lineNumber}
        </a>
      );
      const rowState = isAnchored ? "bg-muted/70" : "hover:bg-muted/50";

      if (line.isGroupStart && group) {
        const isCollapsed = collapsed.has(group.id);
        return (
          <button
            type="button"
            className={cn(ROW, "cursor-pointer text-left", rowState)}
            style={{ gridTemplateColumns: `40px auto ${indentLevel * 16}px 16px 1fr` }}
            onClick={() => toggleGroup(group.id)}
          >
            {lineLink(true)}
            <span className={TIME}>{formatClock(line.timestamp)}</span>
            <span />
            <ChevronRight
              className={cn(
                "mt-0.5 size-3 shrink-0 transition-transform duration-200 ease-out",
                !isCollapsed && "rotate-90",
              )}
            />
            <Ansi useClasses linkify>
              {line.body}
            </Ansi>
          </button>
        );
      }

      if (hasGroups) {
        const groupInfo = lineToGroup.get(index);
        const hideTimestamp = groupInfo && groupsWithUniformTimestamps.has(groupInfo.groupId);
        return (
          <div
            className={cn(ROW, "whitespace-pre-wrap", getMarkerClass(line.markerType), rowState)}
            style={{ gridTemplateColumns: `40px auto ${indentLevel * 16}px 16px 1fr` }}
          >
            <Accent type={line.markerType} />
            {lineLink(false)}
            <span className={cn(TIME, hideTimestamp && "invisible")}>
              {formatClock(line.timestamp)}
            </span>
            <span />
            <span />
            <Ansi useClasses linkify>
              {line.body}
            </Ansi>
          </div>
        );
      }

      return (
        <div
          className={cn(ROW, "whitespace-pre-wrap", getMarkerClass(line.markerType), rowState)}
          style={{
            gridTemplateColumns: `40px auto 1fr`,
            paddingLeft: `${indentLevel * 16 + 4}px`,
          }}
        >
          <Accent type={line.markerType} />
          {lineLink(false)}
          <span className={TIME}>{formatClock(line.timestamp)}</span>
          <Ansi useClasses linkify>
            {line.body}
          </Ansi>
        </div>
      );
    },
    [
      visibleLines,
      lines,
      groups,
      collapsed,
      anchoredLine,
      lineOffset,
      firstItemIndex,
      lineToGroup,
      groupsWithUniformTimestamps,
      toggleGroup,
      handleLineClick,
    ],
  );

  // Memoised so the loaders keep one identity across unrelated re-renders and
  // remount only when the loading state really flips. The scroller is safe
  // either way: virtuoso reads each slot of this map separately and ignores a
  // value it has already seen, and `Scroller` is the same module-level
  // component every time.
  const components = useMemo(
    () => ({
      ...virtuosoScrollAreaComponents,
      Header: isLoadingPrevious
        ? () => (
            <div className="text-muted-foreground flex items-center justify-center gap-2 py-2 text-xs">
              <Spinner className="size-3" />
              Loading older logs...
            </div>
          )
        : undefined,
      Footer: isLoadingNext
        ? () => (
            <div className="text-muted-foreground flex items-center justify-center gap-2 py-2 text-xs">
              <Spinner className="size-3" />
              Loading newer logs...
            </div>
          )
        : undefined,
    }),
    [isLoadingPrevious, isLoadingNext],
  );

  if (logs.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        No logs found
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header with expand/collapse buttons */}
      <div className="flex min-h-9 items-center justify-between border-b px-3 py-1.5">
        {stepName && <span className="text-xs font-medium">{stepName}</span>}
        {!stepName && <span />}
        <div className="flex items-center gap-1">
          {actions}
          {groups.length > 0 && (
            <>
              <button
                type="button"
                onClick={expandAll}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "h-6 gap-1 px-2 text-xs",
                )}
              >
                <ChevronsUpDown className="size-3" />
                Expand
              </button>
              <button
                type="button"
                onClick={collapseAll}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "h-6 gap-1 px-2 text-xs",
                )}
              >
                <ChevronsDownUp className="size-3" />
                Collapse
              </button>
            </>
          )}
        </div>
      </div>

      {/* Virtualized log content */}
      <div className="min-h-0 flex-1 font-mono text-[0.75rem]">
        <Virtuoso
          // The scroller renders a ScrollArea root that needs a definite
          // height of its own; virtuoso's `height: 100%` reaches the viewport
          // inside it, not this box.
          className="h-full"
          totalCount={visibleLines.length}
          firstItemIndex={firstItemIndex}
          initialTopMostItemIndex={
            initialAnchorIndex ??
            (initialScrollToBottom ? firstItemIndex + visibleLines.length - 1 : firstItemIndex)
          }
          overscan={50}
          followOutput={initialScrollToBottom}
          startReached={() => {
            if (onLoadPrevious && !isLoadingPrevious) {
              onLoadPrevious();
            }
          }}
          endReached={() => {
            if (onLoadNext && !isLoadingNext) {
              onLoadNext();
            }
          }}
          itemContent={renderLine}
          components={components}
        />
      </div>
    </div>
  );
}
