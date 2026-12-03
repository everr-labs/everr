import Link from "fumadocs-core/link";
import type { ReactNode } from "react";

export function FeatureGrid({ children }: { children: ReactNode }) {
  return <div className="not-prose grid gap-4 md:grid-cols-2">{children}</div>;
}

// A product area: what it does, then the pages that cover it. Drawn like the section panels on
// the docs home (SectionPanels), in the section's accent
export function FeatureCard({
  icon,
  title,
  description,
  links,
  badge,
}: {
  icon: ReactNode;
  title: string;
  description: ReactNode;
  links: { label: string; href: string }[];
  badge?: string;
}) {
  return (
    // The card spans two rows of the grid (header, links) and shares them with its neighbors, so
    // headers in a row line up whatever the length of their descriptions
    <section className="row-span-2 grid grid-rows-subgrid gap-0 rounded-xl border bg-card/40 transition-colors hover:border-(--nav-accent)/30">
      <div className="flex items-start gap-3 p-4 pb-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-(--nav-accent)/12 text-(--nav-accent) [&_svg]:size-4">
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-sm font-medium">
            {title}
            {badge && (
              <span className="rounded-full border px-1.5 text-[0.6875rem] font-normal text-muted-foreground">
                {badge}
              </span>
            )}
          </span>
          <span className="text-xs leading-relaxed text-muted-foreground">{description}</span>
        </span>
      </div>
      <ul className="flex flex-col border-t px-2 py-2">
        {links.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="flex items-center rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-(--nav-accent)/8 hover:text-foreground"
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
