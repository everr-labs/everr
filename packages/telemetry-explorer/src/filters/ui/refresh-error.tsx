import { Button } from "@everr/ui/components/button";

/**
 * A refresh that failed over a list still showing its loaded rows. It sits
 * above the rows instead of replacing them, so the list keeps its scroll
 * position. The raw error stays out: it can be a whole HTML page.
 */
export function RefreshError({
  noun,
  onRetry,
}: {
  /** Plural, lower case: "traces". */
  noun: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="bg-destructive/10 flex items-center gap-2 border-b px-3 py-1.5 text-xs"
    >
      <span className="text-destructive min-w-0 flex-1 truncate">{`Couldn't refresh ${noun}.`}</span>
      <Button variant="outline" size="xs" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
