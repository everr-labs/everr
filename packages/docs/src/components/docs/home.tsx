import { cn } from "@everr/ui/lib/utils";
import Link from "fumadocs-core/link";
import type * as PageTree from "fumadocs-core/page-tree";
import { ArrowRight } from "lucide-react";
import { createContext, use } from "react";
import { docsSections, sectionAccent, sectionPages } from "./sections";

/** The docs page tree, for home components that list the sections */
export const HomeTreeContext = createContext<PageTree.Root | null>(null);

const MAX_LINKS = 6;

// One panel per docs section, built from the page tree so it follows the sidebars
export function SectionPanels() {
  const tree = use(HomeTreeContext);
  if (!tree) return null;
  const sections = docsSections(tree);
  return (
    <div className="not-prose grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {sections.map((section) => (
        <SectionPanel key={section.$id ?? section.index?.url} section={section} />
      ))}
    </div>
  );
}

function SectionPanel({ section }: { section: PageTree.Folder }) {
  const { url, pages } = sectionPages(section);
  const shown = pages.slice(0, MAX_LINKS);
  return (
    <section
      className={cn(
        sectionAccent(url),
        "flex flex-col rounded-xl border bg-card/40 transition-colors hover:border-(--nav-accent)/30",
      )}
    >
      <Link href={url} className="group flex items-start gap-3 p-4 pb-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-(--nav-accent)/12 text-(--nav-accent) [&_svg]:size-4">
          {section.icon}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium group-hover:text-white">{section.name}</span>
          {section.description && (
            <span className="text-xs leading-relaxed text-muted-foreground">
              {section.description}
            </span>
          )}
        </span>
      </Link>
      <ul className="flex flex-col border-t px-2 py-2">
        {shown.map((page) => (
          <li key={page.url}>
            <Link
              href={page.url}
              className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-(--nav-accent)/8 hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-(--nav-accent)/75"
            >
              {page.icon}
              <span className="truncate">{page.name}</span>
            </Link>
          </li>
        ))}
      </ul>
      {pages.length > shown.length && (
        <Link
          href={url}
          className="mt-auto flex items-center gap-1.5 border-t px-4 py-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {pages.length - shown.length} more pages
          <ArrowRight className="size-3.5" />
        </Link>
      )}
    </section>
  );
}
