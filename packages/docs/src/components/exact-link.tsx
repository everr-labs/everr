import { Link, useRouter } from "@tanstack/react-router";
import type { ComponentProps } from "react";

// Fumadocs' TanStack link, matching only its own URL: by default the router marks a link current
// (aria-current="page") on every page under it, so the docs home link would be current everywhere
// in the docs
export function ExactLink({
  href = "",
  prefetch = true,
  children,
  ...props
}: ComponentProps<"a"> & { prefetch?: boolean }) {
  const router = useRouter();
  if (href.startsWith("#")) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  }
  const hashIdx = href.indexOf("#");
  const path = hashIdx === -1 ? href : href.slice(0, hashIdx);
  const searchIdx = path.indexOf("?");
  return (
    <Link
      to={searchIdx === -1 ? path : path.slice(0, searchIdx)}
      search={searchIdx === -1 ? undefined : router.options.parseSearch(path.slice(searchIdx))}
      hash={hashIdx === -1 ? undefined : href.slice(hashIdx + 1)}
      preload={prefetch ? "intent" : false}
      activeOptions={{ exact: true }}
      {...props}
    >
      {children}
    </Link>
  );
}
