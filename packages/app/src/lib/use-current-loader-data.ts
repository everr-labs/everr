import { useMatch, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

/**
 * Reloads the route this component renders when its loader data differs from
 * `current`, the same data derived from what the page now draws. A loader can
 * read a stored result that the live one replaces after the loader ran, and
 * the reload gives the breadcrumb and the time defaults the live data.
 * One reload per value of `current`, so data the loader cannot reach never
 * loops.
 */
export function useCurrentLoaderData(current: unknown): void {
  const router = useRouter();
  const match = useMatch({ strict: false });
  const want = JSON.stringify(current);
  const stale = JSON.stringify(match.loaderData) !== want;
  const id = match.id;
  useEffect(() => {
    if (stale) void router.invalidate({ filter: (candidate) => candidate.id === id });
  }, [router, id, want, stale]);
}
