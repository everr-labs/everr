import { cn } from "@everr/ui/lib/utils";
import Link from "fumadocs-core/link";
import { Check } from "lucide-react";

export type TutorialStep = { url: string; title: string };

// The tutorial's parts above the table of contents: where you are, and a link to every part
export function TutorialSteps({ steps, current }: { steps: TutorialStep[]; current: number }) {
  return (
    <nav aria-label="Quick start parts" className="mb-5 flex flex-col gap-2 border-b pb-5">
      <p className="text-sm text-fd-muted-foreground">Quick start</p>
      <ol className="flex flex-col gap-0.5">
        {steps.map((step, i) => (
          <li key={step.url}>
            <Link
              href={step.url}
              className={cn(
                "flex items-center gap-2.5 rounded-md py-1 text-sm transition-colors",
                i === current
                  ? "text-fd-foreground"
                  : "text-fd-muted-foreground hover:text-fd-accent-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full border text-[0.6875rem] font-medium tabular-nums",
                  i < current && "border-transparent bg-(--nav-accent)/20 text-(--nav-accent)",
                  i === current && "border-transparent bg-(--nav-accent) text-fd-background",
                )}
              >
                {i < current ? <Check className="size-3" /> : i + 1}
              </span>
              {step.title}
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  );
}
