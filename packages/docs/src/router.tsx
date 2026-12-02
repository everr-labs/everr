import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { NotFound } from "@/components/not-found";
import { registerRouter } from "@/lib/route-pattern";
import { deLocalizeUrl, localizeUrl } from "./paraglide/runtime";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    defaultPreload: "intent",
    scrollRestoration: true,
    // The docs page panel scrolls instead of the window. Without this the router carries its
    // position over to the next page; listed here, a new page starts at the top and back and
    // forward still restore where you were
    scrollToTopSelectors: ["[data-page-panel]"],
    defaultNotFoundComponent: NotFound,
    // /it/prezzi is the /pricing route in Italian: routes are matched without the locale
    rewrite: {
      input: ({ url }) => deLocalizeUrl(url),
      output: ({ url }) => localizeUrl(url),
    },
  });
  registerRouter(router);
  return router;
}
