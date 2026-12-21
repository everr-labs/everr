import { cn } from "@everr/ui/lib/utils";

const RESULT_BG: Record<string, string> = {
  success: "bg-success",
  failure: "bg-destructive",
};

/** One result's bar: green passed, red failed, grey anything else. */
export function resultBar(result: string) {
  return cn("h-3.5 w-1 rounded-[1px]", RESULT_BG[result] ?? "bg-muted-foreground/30");
}

/** A job's results, oldest to newest, one bar each. */
export function ResultStrip({ results, className }: { results: string[]; className?: string }) {
  return (
    <div
      className={cn("flex items-center gap-[2px]", className)}
      title={`Last ${results.length} runs, oldest first`}
    >
      {results.map((result, i) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- A fixed sequence of results; position is identity.
          key={i}
          className={resultBar(result)}
        />
      ))}
    </div>
  );
}
