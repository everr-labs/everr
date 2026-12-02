import { cn } from "@everr/ui/lib/utils";
import Link from "fumadocs-core/link";
import { usePathname } from "fumadocs-core/framework";
import {
  type GetLayoutTabsOptions,
  getLayoutTabs,
  isLayoutTabActive,
  type LayoutTab,
} from "fumadocs-ui/layouts/shared";
import { useTreeContext } from "fumadocs-ui/contexts/tree";
import { useNotebookLayout } from "fumadocs-ui/layouts/notebook";
import { sectionAccent } from "./sections";
import { type ComponentProps, useMemo, useRef, useState } from "react";
import { useGlide } from "@/components/ui/use-glide";
import { Actions, SiteLogo } from "@/components/site-header";

// Keeps each section's bare icon: the default wraps it in a boxed tile sized for the sidebar
const sectionTabsOptions: GetLayoutTabsOptions = {
  transform: (option, folder) => ({ ...option, icon: folder.icon }),
};

function SectionTabs({ tabs, className }: { tabs: LayoutTab[]; className?: string }) {
  const pathname = usePathname();
  let selected: string | null = null;
  for (const tab of tabs) if (isLayoutTabActive(tab, pathname)) selected = tab.url;
  const [hovered, setHovered] = useState<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  // As in the site header: a pill follows the pointer and rests on the current section
  useGlide(nav, pill, hovered ?? selected);
  return (
    <nav
      ref={nav}
      aria-label="Docs sections"
      onPointerLeave={() => setHovered(null)}
      className={cn(
        "group/glide relative flex min-w-0 items-stretch gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-2 left-0 md:inset-y-3"
      >
        <span
          ref={pill}
          className="block h-full w-0 rounded-md bg-[color-mix(in_srgb,var(--foreground)_8%,var(--background))] opacity-0 will-change-transform md:bg-[color-mix(in_srgb,var(--foreground)_8%,var(--sidebar))] transition-[transform,width,opacity] duration-300 ease-out-expo motion-reduce:transition-none"
        />
      </span>
      {tabs.map((tab) => {
        const active = tab.url === selected;
        return (
          <Link
            key={tab.url}
            href={tab.url}
            data-glide={tab.url}
            aria-current={active ? "page" : undefined}
            onPointerEnter={() => setHovered(tab.url)}
            onFocus={() => setHovered(tab.url)}
            onBlur={() => setHovered(null)}
            className={cn(
              sectionAccent(tab.url),
              "relative inline-flex items-center gap-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors",
              active
                ? // Until the pill is placed, the current tab draws its own
                  "isolate text-white before:absolute before:inset-x-0 before:inset-y-2 before:-z-10 before:rounded-md before:bg-[color-mix(in_srgb,var(--foreground)_8%,var(--background))] group-data-glide-ready/glide:before:hidden md:before:inset-y-3 md:before:bg-[color-mix(in_srgb,var(--foreground)_8%,var(--sidebar))]"
                : "text-fd-muted-foreground hover:text-fd-foreground",
            )}
          >
            {tab.icon && (
              <span className="flex size-4 shrink-0 text-(--nav-accent)/75 [&_svg]:size-4">
                {tab.icon}
              </span>
            )}
            {tab.title}
          </Link>
        );
      })}
    </nav>
  );
}

// Replaces the Notebook layout's own header with the docs bar: the site logo, the docs sections in
// place of the site links, and the site actions. It spans the full width (the layout gives its
// header only the centered columns) and lives inside the layout, so it stays mounted from page to
// page and can reach the page tree and the sidebar. Small screens have no room for the sections:
// the menu button opens the sidebar, which lists them first (SectionMenu)
export function DocsHeader(props: ComponentProps<"header">) {
  const { slots } = useNotebookLayout();
  const tabs = useSectionTabs();
  const pathname = usePathname();
  return (
    <header
      id="nd-nav"
      {...props}
      className="sticky top-0 z-40 flex h-14 items-stretch gap-2 bg-background px-4 [grid-area:header] max-md:border-b md:bg-sidebar"
    >
      <div className="mr-3 flex items-center">
        <SiteLogo />
      </div>
      <SectionTabs tabs={tabs} className="max-md:hidden" />
      <div className="ml-auto flex shrink-0 items-center">
        <Actions pathname={pathname} menu={false} />
        {/* The site menu's two-line glyph; the open sidebar has its own close button */}
        <slots.sidebar.trigger
          aria-label="Open menu"
          className="-mr-1.5 ml-1 grid size-9 place-items-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-primary md:hidden"
        >
          <span className="relative block h-3 w-5" aria-hidden="true">
            <span className="absolute inset-x-0 top-0 h-0.5 rounded-full bg-foreground" />
            <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground" />
          </span>
        </slots.sidebar.trigger>
      </div>
    </header>
  );
}

// The sections, for the sidebar on small screens where the docs bar has no room for its tabs.
// Fumadocs draws it at the top of both sidebars and passes the drawer's close button as children;
// the desktop sidebar sits beside the tabs, so it hides there
export function SectionMenu({ children, className, ...props }: ComponentProps<"div">) {
  const tabs = useSectionTabs();
  const pathname = usePathname();
  return (
    <div {...props} className={cn("flex flex-col gap-3 p-4 pb-2 md:hidden", className)}>
      {children}
      <nav aria-label="Docs sections" className="grid grid-cols-2 gap-1.5 border-b pb-4">
        {tabs.map((tab) => {
          const active = isLayoutTabActive(tab, pathname);
          return (
            <Link
              key={tab.url}
              href={tab.url}
              aria-current={active ? "page" : undefined}
              className={cn(
                sectionAccent(tab.url),
                "flex items-center gap-2 rounded-md border px-2.5 py-2 text-sm font-medium transition-colors [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-(--nav-accent)",
                active
                  ? "border-(--nav-accent)/40 bg-(--nav-accent)/10 text-white"
                  : "text-fd-muted-foreground hover:text-fd-foreground",
              )}
            >
              {tab.icon}
              {tab.title}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

// The layout gets no tabs, so it draws no section switcher of its own: the docs bar and the
// small-screen menu draw these
function useSectionTabs() {
  const { full } = useTreeContext();
  return useMemo(() => getLayoutTabs(full, sectionTabsOptions), [full]);
}
