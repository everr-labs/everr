import { kickerClass } from "@everr/ui/lib/typography";
import { cn } from "@everr/ui/lib/utils";
import Link from "fumadocs-core/link";
import { usePathname } from "fumadocs-core/framework";
import { flattenTree } from "fumadocs-core/page-tree";
import type { SidebarPageTreeComponents } from "fumadocs-ui/components/sidebar/page-tree";
import type { MouseEvent, ReactNode } from "react";

// Sidebar groups read like the app's: a small uppercase label, not a heading
const Separator: SidebarPageTreeComponents["Separator"] = ({ item }) => (
  <p className={cn(kickerClass, "mt-6 mb-1.5 px-2 first:mt-0")}>{item.name}</p>
);

// A folder inside a section is a guide in parts (the quick start): one sidebar entry that opens its
// first part and stays current on all of them, as the parts link to each other on the page.
// Classes as Fumadocs' own sidebar item
const Folder: SidebarPageTreeComponents["Folder"] = ({ item }) => {
  const pathname = usePathname();
  const parts = flattenTree(item.children);
  const first = item.index ?? parts[0];
  if (!first) return null;
  const active = first.url === pathname || parts.some((part) => part.url === pathname);
  return (
    <Link
      href={first.url}
      data-active={active}
      className="relative flex flex-row items-center gap-2 rounded-lg p-2 text-start text-fd-muted-foreground transition-colors wrap-anywhere hover:bg-fd-accent/50 hover:text-fd-accent-foreground/80 hover:transition-none data-[active=true]:bg-fd-primary/10 data-[active=true]:text-fd-primary data-[active=true]:hover:transition-colors [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {item.icon}
      {item.name}
    </Link>
  );
};

export const sidebarComponents: Partial<SidebarPageTreeComponents> = { Separator, Folder };

// A jump to a heading on the same page (table of contents, heading links) glides, so the reader
// sees which way they went (docs.css). Only for that jump: the router restores positions by
// setting scrollTop, which a standing smooth scroll-behavior would animate too
function smoothAnchorJump(event: MouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element) || !event.target.closest('a[href^="#"]')) return;
  const panel = event.currentTarget;
  panel.dataset.smooth = "";
  const done = () => delete panel.dataset.smooth;
  panel.addEventListener("scrollend", done, { once: true });
  // No scroll at all (already there) sends no scrollend
  setTimeout(done, 1000);
}

// The page panel of the app shell: the page and its table of contents scroll inside a lighter,
// rounded layer, and the frame around it (docs bar, sidebar) stays put. It has
// its own grid with the areas the docs page places itself in, centering the article and its
// table of contents, and resets the sticky offsets the page measures from the window to its own
// top. From md up it sits 0.5rem in from the right and bottom edges, as in the app.
// `contain: paint` keeps its content out of the window's scroll height: without it the window
// scrolls by however much the page is taller than the panel (fumadocs 16.19 page markup).
const panelTemplate = `". toc-popover toc-popover ." auto ". main toc ." 1fr / minmax(0, 1fr) minmax(0, 61rem) var(--fd-toc-width) minmax(0, 1fr)`;

export function ShellPanel({ children }: { children: ReactNode }) {
  return (
    <div
      data-page-panel=""
      onClickCapture={smoothAnchorJump}
      style={{ gridTemplate: panelTemplate }}
      className="grid min-h-0 overflow-y-auto overscroll-y-contain bg-background [contain:paint] [grid-area:panel] [--fd-docs-height:calc(100dvh-6.25rem)] [--fd-docs-row-2:0px] [--fd-docs-row-3:var(--fd-toc-popover-height)] md:mr-2 md:mb-2 md:rounded-xl md:border md:[--fd-docs-height:calc(100dvh-4rem)]"
    >
      {children}
    </div>
  );
}
