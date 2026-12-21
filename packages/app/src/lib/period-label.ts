import { resolveTimeRange, type TimeRange } from "@everr/ui/lib/time-range";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The range's length in words: "7 days", "24 hours". */
export function periodLabel(timeRange: TimeRange) {
  const { fromDate, toDate } = resolveTimeRange(timeRange);
  const length = toDate.getTime() - fromDate.getTime();
  const days = Math.round(length / DAY);
  if (length >= DAY && Math.abs(length - days * DAY) < HOUR) {
    return days === 1 ? "day" : `${days} days`;
  }
  const hours = Math.max(1, Math.round(length / HOUR));
  return hours === 1 ? "hour" : `${hours} hours`;
}
