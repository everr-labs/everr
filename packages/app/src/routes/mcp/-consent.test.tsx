import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  requireEmailVerification: true,
  emailVerified: true,
  rawSearch: "?client_id=client&ba_param=client_id&ba_param=scope&sig=signed",
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ history: { location: { search: mocks.rawSearch } } }),
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: { redirect: string };
    children: ReactNode;
  }) => <a href={to + "?" + new URLSearchParams(search)}>{children}</a>,
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useRouteContext: () => ({
      requireEmailVerification: mocks.requireEmailVerification,
      session: { user: { emailVerified: mocks.emailVerified } },
    }),
    useLoaderData: () => ({
      organizations: [{ id: "org-a", name: "Org A" }],
      activeOrganizationId: "org-a",
    }),
    useSearch: () => mocks.search,
  }),
}));
vi.mock("#app/data/mcp/oauth.ts", () => ({
  setActiveMcpOrganization: vi.fn(),
  submitMcpConsent: vi.fn(),
}));
vi.mock("#app/lib/auth-client.ts", () => ({ authClient: {} }));

import { Route } from "./consent";

const base = { client_id: "client-123", scope: "observability:read offline_access" };

beforeEach(() => {
  mocks.search = { ...base };
  mocks.requireEmailVerification = true;
  mocks.emailVerified = true;
});

function renderPage() {
  const Component = Route.options.component as React.ComponentType;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Component />
    </QueryClientProvider>,
  );
}

it("returns a legacy Cloud user to the original signed consent request after verification", () => {
  mocks.emailVerified = false;
  renderPage();
  const link = screen.getByRole("link", { name: "Verify email" });
  const target = new URL(link.getAttribute("href")!, "http://localhost");
  expect(target.pathname).toBe("/auth/verify-email");
  expect(target.searchParams.get("redirect")).toBe("/mcp/consent" + mocks.rawSearch);
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("allows self-hosted users to continue to consent with an unverified email", () => {
  mocks.requireEmailVerification = false;
  mocks.emailVerified = false;
  renderPage();
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
});

it("shows a loopback destination as an app on this computer", () => {
  mocks.search = { ...base, redirect_uri: "http://localhost:3118/callback" };
  renderPage();

  expect(screen.getByText("An app on this computer")).toBeVisible();
  expect(screen.getByText("(localhost:3118)")).toBeVisible();
  expect(screen.getByText("client-123")).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
});

it("shows a remote destination by its address", () => {
  mocks.search = { ...base, redirect_uri: "https://attacker.example/cb" };
  renderPage();

  expect(screen.getByText("attacker.example")).toBeVisible();
  expect(screen.queryByText("An app on this computer")).toBeNull();
});

it.each([undefined, "not a url"])(
  "says the destination is unknown when redirect_uri is %s",
  (redirect_uri) => {
    mocks.search = { ...base, redirect_uri };
    renderPage();

    expect(screen.getByText("An unknown destination")).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  },
);
