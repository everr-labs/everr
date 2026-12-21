import { formatDuration } from "@everr/ui/lib/formatting";
export function getSuccessRateVariant(
  rate: number,
  thresholds: { good: number; fair: number } = { good: 80, fair: 50 },
): "default" | "secondary" | "destructive" {
  if (rate >= thresholds.good) return "default";
  if (rate >= thresholds.fair) return "secondary";
  return "destructive";
}

export function getFailureRateColor(rate: number): string {
  if (rate >= 50) return "text-destructive";
  if (rate >= 20) return "text-orange-400";
  return "text-warning";
}

export function parseDuration(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Plain number → treat as milliseconds
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);

  // Parse segments: "1m30s", "200ms", "1.5s", "2m", etc.
  let totalMs = 0;
  let matched = false;
  const regex = /(\d+(?:\.\d+)?)\s*(ms|s|m)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(trimmed)) !== null) {
    matched = true;
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === "ms") totalMs += value;
    else if (unit === "s") totalMs += value * 1000;
    else if (unit === "m") totalMs += value * 60000;
  }

  return matched ? totalMs : null;
}

/** A duration in milliseconds, or "-" when there is none. */
export function formatMs(value: number | null | undefined): string {
  return value ? formatDuration(value, "ms") : "-";
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const k = 1024;
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const value = bytes / k ** i;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[i]}`;
}

export function formatPercent(value: number): string {
  if (value >= 10) return `${Math.round(value)}%`;
  return `${value.toFixed(1)}%`;
}

import { parseTimestampAsUTC } from "@everr/ui/lib/timestamp";

export function normalizeTimestampToUtc(timestamp: string): string {
  const parsed = parseTimestampAsUTC(timestamp);
  return parsed ? parsed.toISOString() : timestamp;
}
