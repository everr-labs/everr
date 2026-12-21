import { DataTable } from "@everr/ui/components/data-table";
import { Skeleton } from "@everr/ui/components/skeleton";
import { cn } from "@everr/ui/lib/utils";
import type { ReactNode } from "react";

/** Makes a link cover its whole row, so the row navigates. */
export const ROW_LINK = "outline-none after:absolute after:inset-0 after:content-['']";
/** A link inside a `ROW_LINK` row, kept above the row's own link. */
export const NESTED_LINK = "relative z-10 hover:underline";

/** A column of a CI table. */
export interface CiColumn<T> {
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** `end` for numbers, so they line up by place value. */
  align?: "start" | "end";
  /** Takes the width the other columns leave; its text truncates. */
  grow?: boolean;
}

const EDGES = "px-3 first:pl-4 last:pr-4";

/**
 * A CI page's table: the dashboards' table, with rows sized for scanning. Its
 * header sticks while the panel it sits in scrolls; `scrollable` gives it its
 * own scroll box when nothing around it scrolls. A row whose cell holds a
 * `ROW_LINK` link opens it from anywhere on the row.
 */
export function CiTable<T>({
  rows,
  columns,
  rowKey,
  empty,
  rowHeight = "h-10",
  scrollable = false,
}: {
  rows: T[];
  columns: CiColumn<T>[];
  rowKey: (row: T) => string;
  /** Shown in place of the table when there are no rows. */
  empty: ReactNode;
  rowHeight?: string;
  scrollable?: boolean;
}) {
  return (
    <DataTable
      data={rows}
      rowKey={rowKey}
      emptyState={<CiListEmpty>{empty}</CiListEmpty>}
      bordered
      stickyHeader={!scrollable}
      scrollable={scrollable}
      rowClassName={() => "group relative"}
      columns={columns.map((column) => ({
        header: column.header,
        align: column.align,
        className: cn(
          "text-muted-foreground h-8 border-b text-xs font-normal",
          EDGES,
          column.grow && "w-full",
        ),
        cellClassName: cn(
          "border-b whitespace-nowrap",
          EDGES,
          rowHeight,
          column.grow && "max-w-0 min-w-48",
        ),
        cell: column.cell,
      }))}
    />
  );
}

/** Shown in place of a table while its rows load. */
export function TablePending() {
  return (
    <div className="space-y-2 p-3">
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  );
}

/** Shown in place of a list with nothing in it. */
export function CiListEmpty({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground px-4 py-10 text-center text-sm">{children}</p>;
}
