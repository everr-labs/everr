import { productClient } from "@composition/client";
import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { entry } from "@composition/entry";
import { analytics } from "@composition/analytics";

import { getGithubConfiguration } from "#app/integrations/github/configuration.ts";
import { requireEmailVerification } from "#app/identity/server.ts";
import { expectOrganization } from "#app/lib/expected-organization.ts";
import { socialProviders } from "#app/lib/auth-providers.server.ts";
import { mailer } from "#app/lib/mailer.server.ts";
import {
  revalidateRootAccess,
  rootContextKey,
  routeAccessQuery,
} from "#app/lib/route-access-cache.ts";
import { getRootSession } from "#app/lib/session.server.ts";
import { requireVerifiedEmailForPage } from "#app/lib/email-verification-access.ts";
import favicon from "@everr/ui/assets/favicon.svg?url";
import { Toaster } from "@everr/ui/components/sonner";
import { TooltipProvider } from "@everr/ui/components/tooltip";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { FormDevtoolsPanel } from "@tanstack/react-form-devtools";
import { focusManager, type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  redirect,
  Scripts,
  useRouter,
} from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { useEffect } from "react";
import { createIsomorphicFn, createServerFn } from "@tanstack/react-start";
import { getCookie, getRequestHeaders, getRequestUrl } from "@tanstack/react-start/server";
import appCss from "#app/styles/app.css?url";
import { CONSENT_COOKIE, isConsentDecision } from "#app/telemetry/consent.ts";
import { NavigationProgress } from "#app/components/navigation-progress.tsx";
import type { RouterContext } from "../router";

// The route context is readable by any script on the page, so it never carries
// the session token.
function withoutToken<T extends { token: string }>({ token: _token, ...session }: T) {
  return session;
}

// Load session and consent together so auth guards see the same session.
const getRootContext = createServerFn({ method: "GET" }).handler(async () => {
  const [session, entryState] = await Promise.all([
    getRootSession({ headers: getRequestHeaders() }),
    entry.getEntryState?.(),
  ]);
  const consentValue = getCookie(CONSENT_COOKIE);
  return {
    emailEnabled: mailer !== null,
    requireEmailVerification,
    googleSignInEnabled: Boolean(socialProviders?.google),
    githubEnabled: Boolean(getGithubConfiguration()),
    session:
      session?.session && session?.user
        ? { user: session.user, session: withoutToken(session.session) }
        : null,
    consent: isConsentDecision(consentValue) ? consentValue : undefined,
    entryState,
  };
});

const rootContextQuery = routeAccessQuery(rootContextKey, () => getRootContext());

export type RootContext = Awaited<ReturnType<typeof getRootContext>>;

async function loadRootContext(
  queryClient: QueryClient,
  location: RootBeforeLoadOptions["location"],
  documentLocation?: Pick<URL, "pathname" | "search">,
) {
  // Until an organization guard sets it again for the page being opened.
  expectOrganization(undefined);
  const rootContext = await queryClient.ensureQueryData(rootContextQuery);
  // A session can end while no page is open (it expired, or was revoked from
  // another device): what it stored in this browser goes too.
  if (!rootContext.session) void clearPersistentLocalCache();
  requireVerifiedEmailForPage(
    rootContext,
    location,
    documentLocation?.pathname === location.pathname ? documentLocation.search : undefined,
  );
  const entryRedirect =
    rootContext.entryState &&
    productClient.getEntryRedirect?.(rootContext.entryState, location.pathname);
  if (entryRedirect)
    throw "href" in entryRedirect
      ? redirect({ href: entryRedirect.href, replace: true })
      : redirect({ to: entryRedirect.to, replace: true });
  return rootContext;
}

type RootBeforeLoadOptions = {
  location: { pathname: string; href: string; search: Record<string, unknown> };
  context: { queryClient: QueryClient };
};

export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: createIsomorphicFn()
    .server(async ({ location, context }: RootBeforeLoadOptions) => {
      if (process.env.TSS_PRERENDERING === "true")
        return {
          session: null,
          consent: undefined,
          emailEnabled: false,
          requireEmailVerification: false,
          googleSignInEnabled: false,
          githubEnabled: false,
        };
      return loadRootContext(context.queryClient, location, getRequestUrl());
    })
    .client(({ location, context }: RootBeforeLoadOptions) =>
      loadRootContext(
        context.queryClient,
        location,
        typeof window !== "undefined" ? window.location : undefined,
      ),
    ),
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "Everr",
      },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      {
        rel: "icon",
        href: "/favicon.ico",
      },
      {
        rel: "icon",
        type: "image/svg+xml",
        href: favicon,
      },
    ],
  }),
  shellComponent: ShellComponent,
  component: Component,
});

const { ConsentGate } = analytics;

function Component() {
  // Selected one by one: `beforeLoad` returns a new context every navigation,
  // which re-rendered everything here (the toaster, the devtools).
  const queryClient = Route.useRouteContext({ select: (context) => context.queryClient });
  const consent = Route.useRouteContext({ select: (context) => context.consent });
  const router = useRouter();

  useEffect(() => {
    let checking = false;
    return focusManager.subscribe((focused) => {
      if (!focused || checking) return;
      checking = true;
      revalidateRootAccess(queryClient, router, () => getRootContext())
        // Offline or a failed request: the next focus or data request checks again.
        .catch(() => {})
        .finally(() => {
          checking = false;
        });
    });
  }, [queryClient, router]);

  // Mount consent state only after the browser has loaded the real context.
  if (router.isShell()) return <Outlet />;

  return (
    <TooltipProvider>
      <QueryClientProvider client={queryClient}>
        <NavigationProgress />
        {ConsentGate ? (
          <ConsentGate initialConsent={consent}>
            <Outlet />
          </ConsentGate>
        ) : (
          <Outlet />
        )}
        <TanStackDevtools
          config={{ position: "bottom-right" }}
          plugins={[
            {
              name: "Tanstack Router",
              render: <TanStackRouterDevtoolsPanel />,
            },
            {
              name: "React Query",
              render: <ReactQueryDevtoolsPanel />,
            },
            {
              name: "React Form",
              render: <FormDevtoolsPanel />,
            },
          ]}
        />
      </QueryClientProvider>
    </TooltipProvider>
  );
}

function ShellComponent({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Toaster />
        <Scripts />
      </body>
    </html>
  );
}
