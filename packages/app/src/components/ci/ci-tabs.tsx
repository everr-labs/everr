import { cn } from "@everr/ui/lib/utils";
import type { ReactNode } from "react";

/** Tabs under a CI page's header; each tab is a link the page builds. */
export function CiTabs({
  tabs,
}: {
  tabs: { key: string; active: boolean; render: (className: string) => ReactNode }[];
}) {
  return (
    <nav className="flex shrink-0 items-center gap-1 border-b px-3 text-sm" aria-label="Sections">
      {tabs.map((tab) => (
        <span key={tab.key} className="contents">
          {tab.render(
            cn(
              "-mb-px border-b-2 px-2 py-2 transition-colors",
              tab.active
                ? "border-foreground text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground border-transparent",
            ),
          )}
        </span>
      ))}
    </nav>
  );
}
