import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@everr/ui/components/breadcrumb";
import { Skeleton } from "@everr/ui/components/skeleton";
import { cn } from "@everr/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useMatches, useRouter, useRouterState } from "@tanstack/react-router";
import { Fragment, useMemo } from "react";
import type { BreadcrumbSegment } from "../static-data";
import { findNavSection, type NavGroup } from "./nav";

export function ShellBreadcrumb({ nav }: { nav: readonly NavGroup[] }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const presented = useMatches();
  // Mid-navigation the router still shows the previous page, but the URL and
  // sidebar name the next one, so the crumbs follow the pending location.
  // Matches the router already holds are reused, so a crumb from loader data
  // stays put across a search-only change.
  const pendingLocation = useRouterState({
    select: (state) => (state.status === "pending" ? state.location : undefined),
  });
  const matches = useMemo(
    () => (pendingLocation ? router.matchRoutes(pendingLocation) : presented),
    [router, pendingLocation, presented],
  );

  const crumbs: (Required<Omit<BreadcrumbSegment, "unresolved">> & { pending: boolean })[] = [];
  for (const match of matches) {
    const bc = match.staticData?.breadcrumb;
    if (!bc) continue;
    const result = typeof bc === "function" ? bc(match, { queryClient }) : bc;
    if (!result) continue;
    if (typeof result === "string") {
      crumbs.push({
        label: result,
        link: <Link from={match.fullPath} to="." params={match.params} />,
        pending: false,
      });
    } else {
      for (const seg of result) {
        crumbs.push({
          label: seg.label,
          link: seg.link ?? <Link from={match.fullPath} to="." params={match.params} />,
          pending: Boolean(seg.unresolved && pendingLocation),
        });
      }
    }
  }

  if (crumbs.length === 0) return null;

  const found = findNavSection(nav, matches.at(-1)?.pathname ?? "");
  const section = found && {
    accent: found.group.accent,
    icon: found.group.icon ?? found.item.icon,
  };

  return (
    <Breadcrumb className="min-w-0">
      {/* One line: the header is a fixed 48px, so the current page truncates
          instead of wrapping out of it. */}
      <BreadcrumbList className="flex-nowrap">
        {/* The section's sidebar icon, in its colour, so the page carries the
            colour of the place you clicked. */}
        {section && (
          <BreadcrumbItem aria-hidden className={cn(section.accent, "shrink-0")}>
            <section.icon className="size-3.5 text-(--nav-accent)" />
          </BreadcrumbItem>
        )}
        {crumbs.map((crumb, i) => {
          const isLast = i === crumbs.length - 1;
          return (
            <Fragment key={`${crumb.label}-${String(i)}`}>
              {i > 0 && <BreadcrumbSeparator className="hidden shrink-0 md:block" />}
              <BreadcrumbItem className={isLast ? "min-w-0" : "hidden shrink-0 md:inline-flex"}>
                {crumb.pending ? (
                  <Skeleton aria-hidden className="h-3.5 w-24 rounded-sm" />
                ) : isLast ? (
                  <BreadcrumbPage className="truncate" title={crumb.label}>
                    {crumb.label}
                  </BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={crumb.link}>{crumb.label}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
