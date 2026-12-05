/* oxlint-disable query/no-unstable-deps -- Preserve the existing per-render panel result identity during the linter migration. */
import { useTimeRange } from "@everr/telemetry-explorer/shell";
import { toViewerTimeRange } from "@everr/ui/lib/time-range";
import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  extractVariableTokens,
  type VariableMeta,
  type VariableValues,
} from "#app/data/dashboards/interpolate.ts";
import { panelQueryOptions } from "#app/data/dashboards/options.ts";
import type { Panel } from "#app/data/dashboards/schema.ts";
import { pickByNames } from "#app/data/dashboards/variable-values.ts";
import { useTimeAnchor } from "#app/hooks/time-anchor.tsx";
import { getPanelQuerySources, type PanelQuerySource } from "./query-array";
import { useDashboardVariables } from "./use-dashboard-variables";
import { useRetainedPanelData } from "./use-retained-panel-data";
import { drawsOverTime, type QueryResultRow, type ResolvedTimeRange } from "./visualizations";

export interface PanelQueryRequest {
  source: PanelQuerySource;
  variables?: VariableValues;
  variableMeta?: VariableMeta;
  missingName?: string;
  waitingForOptions: boolean;
  /** A used All-variable whose options failed to load or were truncated. */
  optionsError?: string;
}

export interface VariableContext {
  definedNames: Set<string>;
  values: VariableValues;
  meta: VariableMeta;
  pendingAllNames: string[];
  allErrors: Record<string, string>;
}

/** A source runs if it has something to execute. `none` never runs. */
function sourceIsActive(source: PanelQuerySource): boolean {
  if (source.kind === "ClickHouseSQL") return source.sql.trim().length > 0;
  return source.kind === "TestData";
}

function usedVariableNames(source: PanelQuerySource, ctx: VariableContext): string[] {
  if (source.kind !== "ClickHouseSQL") return [];
  return extractVariableTokens(source.sql).filter((n) => ctx.definedNames.has(n));
}

function buildPanelQueryRequest(
  source: PanelQuerySource,
  ctx: VariableContext,
  usedNames: string[],
): PanelQueryRequest {
  // Only ClickHouse SQL carries `$variable` tokens; other sources skip the
  // whole variable-resolution path (no missing/waiting/options states).
  if (source.kind !== "ClickHouseSQL") {
    return { source, waitingForOptions: false };
  }
  const missingName = usedNames.find((n) => ctx.values[n] === undefined);
  const waitingForOptions = usedNames.some((n) => ctx.pendingAllNames.includes(n));
  const optionsError = usedNames.map((n) => ctx.allErrors[n]).find((e) => e !== undefined);
  return {
    source,
    variables: usedNames.length > 0 ? pickByNames(ctx.values, usedNames) : undefined,
    variableMeta: usedNames.length > 0 ? pickByNames(ctx.meta, usedNames) : undefined,
    missingName,
    waitingForOptions,
    optionsError,
  };
}

export function buildPanelQueryRequests(
  sources: PanelQuerySource[],
  ctx: VariableContext,
): PanelQueryRequest[] {
  // Every ClickHouse query in a panel is keyed and gated on the variables used
  // by any of them, so a variable change re-runs the whole panel together and
  // it shows the new data in one go.
  const panelNames = [...new Set(sources.flatMap((source) => usedVariableNames(source, ctx)))];
  return sources.map((source) => buildPanelQueryRequest(source, ctx, panelNames));
}

export type PanelQueriesStatus = "pending" | "error" | "success";

export interface CombinedPanelResult {
  status: PanelQueriesStatus;
  data?: QueryResultRow[][];
  errorMessage?: string;
}

export interface SingleQueryState {
  active: boolean;
  missingName?: string;
  optionsError?: string;
  isPending: boolean;
  isPlaceholderData?: boolean;
  isError: boolean;
  error?: unknown;
  rows?: QueryResultRow[];
  /** The window the rows were queried for. */
  window?: { from: string; to: string };
}

export function combineQueryStates(states: SingleQueryState[]): CombinedPanelResult {
  for (const s of states) {
    if (!s.active) continue;
    if (s.missingName !== undefined) {
      return {
        status: "error",
        errorMessage: `Select a value for $${s.missingName}`,
      };
    }
    if (s.optionsError !== undefined) {
      return { status: "error", errorMessage: s.optionsError };
    }
    if (s.isError) {
      return {
        status: "error",
        errorMessage: s.error instanceof Error ? s.error.message : String(s.error),
      };
    }
  }

  const active = states.filter((s) => s.active);
  if (active.length === 0) return { status: "success", data: undefined };
  if (active.some((s) => s.isPending || s.isPlaceholderData || s.rows === undefined)) {
    return { status: "pending" };
  }
  // Live results of one panel share a window. Stored ones can come from
  // different visits, and stay apart until the live ones replace them.
  const windows = new Set(
    active.flatMap((s) => (s.window ? [`${s.window.from} ${s.window.to}`] : [])),
  );
  if (windows.size > 1) return { status: "pending" };
  return { status: "success", data: active.map((s) => s.rows ?? []) };
}

export interface DashboardPanelData extends CombinedPanelResult {
  /**
   * Absolute range the visualization renders against (axis domain, brush):
   * the exact window the shown data was queried for.
   */
  timeRange: ResolvedTimeRange;
}

/**
 * Everything a dashboard panel needs to render, behind one interface: the
 * effective time range, variable resolution, query building, execution, and
 * result merging. The panel hands in its `panel` spec and gets back
 * `{ status, data, errorMessage, timeRange }` — no time-range threading, no
 * intermediate hooks to coordinate. The variable bar still uses
 * `useDashboardVariables` directly for its pickers.
 */
export function useDashboardPanelData(
  panel: Panel,
  options?: { enabled?: boolean },
): DashboardPanelData {
  const active = options?.enabled ?? true;
  // Effective range: explicit URL params, else the dashboard's route defaults,
  // else the global default — resolved before first render (no flash). The
  // variable-options queries read the same range internally.
  const { from, to } = useTimeRange().timeRange;
  // Every panel on the page reads the range at the same instant.
  const { at, epoch } = useTimeAnchor();
  const range = useMemo(() => toViewerTimeRange({ from, to }, new Date(at)), [from, to, at]);

  const { variables, values, meta, pendingAllNames, allErrors } = useDashboardVariables();
  const definedNames = useMemo(() => new Set(variables.map((v) => v.spec.name)), [variables]);
  const sources = useMemo(() => getPanelQuerySources(panel), [panel]);
  const requests = useMemo(
    () =>
      buildPanelQueryRequests(sources, {
        definedNames,
        values,
        meta,
        pendingAllNames,
        allErrors,
      }),
    [sources, definedNames, values, meta, pendingAllNames, allErrors],
  );

  const overTime = drawsOverTime(panel.spec.plugin.kind);
  const results = useQueries({
    queries: requests.map((r) => ({
      ...panelQueryOptions(
        r.source,
        { from, to },
        range,
        epoch,
        overTime,
        r.variables,
        r.variableMeta,
      ),
      placeholderData: keepPreviousData,
      enabled:
        active &&
        sourceIsActive(r.source) &&
        r.missingName === undefined &&
        r.optionsError === undefined &&
        !r.waitingForOptions,
    })),
  });

  const combined = useMemo(
    () =>
      combineQueryStates(
        requests.map((r, i) => ({
          active: sourceIsActive(r.source),
          missingName: r.missingName,
          optionsError: r.optionsError,
          isPending: results[i]?.isPending ?? false,
          isPlaceholderData: results[i]?.isPlaceholderData,
          isError: results[i]?.isError ?? false,
          error: results[i]?.error,
          rows: results[i]?.data?.rows,
          window: results[i]?.data?.timeRange,
        })),
      ),
    [requests, results],
  );

  // Before any query has returned there is no queried window yet, so a
  // loading panel draws its axis over the range it asked for.
  const fallback = useMemo(() => ({ from: new Date(range.from), to: new Date(range.to) }), [range]);
  // Keep the last complete batch and its axis range together while replacement
  // queries finish. A panel can have several queries that resolve separately.
  // The panel's queries all read one range. Placeholder data belongs to the
  // previous key, so its window is ignored.
  const queried = results.find((r) => !r.isPlaceholderData && r.data?.timeRange)?.data?.timeRange;
  const timeRange = useMemo(
    () => (queried ? { from: new Date(queried.from), to: new Date(queried.to) } : fallback),
    [queried, fallback],
  );
  return useRetainedPanelData(panel, { ...combined, timeRange });
}
