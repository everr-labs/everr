import { DropdownMenuItem } from "@everr/ui/components/dropdown-menu";
import { SidebarProvider } from "@everr/ui/components/sidebar";
import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import {
  readPersistentLocalCache,
  seedPersistentLocalCache,
} from "@everr/ui/testing/persistent-local-cache";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ role: "owner" }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouteContext: () => ({ githubEnabled: false }),
}));
vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: {
    useSession: () => ({
      data: {
        user: { id: "user", name: "Test User", email: "user@example.test" },
      },
    }),
    useActiveOrganization: () => ({
      data: {
        name: "Workspace",
        members: [{ userId: "user", role: state.role }],
      },
    }),
    signOut: ({ fetchOptions }: { fetchOptions: { onSuccess: () => void } }) =>
      Promise.resolve(fetchOptions.onSuccess()),
  },
}));
vi.mock("#app/telemetry/consent-gate.tsx", () => ({
  useOpenConsentSettings: () => vi.fn(),
}));

import { UserMenu } from "./nav-user";

beforeEach(() => {
  state.role = "owner";
});

afterEach(async () => {
  await clearPersistentLocalCache();
});

it.each(["owner", "member"])(
  "renders actions in their allowed menu sections for %s",
  async (role) => {
    state.role = role;
    const user = userEvent.setup();
    render(
      <SidebarProvider>
        <UserMenu
          organizationSwitcher={<DropdownMenuItem>Switch organization</DropdownMenuItem>}
          organizationItems={<DropdownMenuItem>Admin action</DropdownMenuItem>}
        />
      </SidebarProvider>,
    );
    await user.click(screen.getByRole("button", { name: /Test User/ }));
    expect(await screen.findByRole("menuitem", { name: "Switch organization" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Admin action" }) !== null).toBe(
      role === "owner",
    );
    expect(screen.queryByRole("menuitem", { name: "Members" }) !== null).toBe(role === "owner");
    expect(screen.getByRole("menuitem", { name: "Account settings" })).toBeVisible();
  },
);

it("removes what the browser stored for the organization on log out", async () => {
  await seedPersistentLocalCache([[["dashboards", "list"], ["checkout"]]]);
  expect(await readPersistentLocalCache(["dashboards", "list"])).toEqual(["checkout"]);
  const user = userEvent.setup();
  render(
    <SidebarProvider>
      <UserMenu organizationSwitcher={null} organizationItems={null} />
    </SidebarProvider>,
  );

  await user.click(screen.getByRole("button", { name: /Test User/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Log out" }));

  await waitFor(async () =>
    expect(await readPersistentLocalCache(["dashboards", "list"])).toBeUndefined(),
  );
});
