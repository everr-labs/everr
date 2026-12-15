import type * as ReactRouter from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ConsentGate } from "#app/telemetry/consent-gate.tsx";

const mocks = vi.hoisted(() => ({
  googleEnabled: true,
  updateUser: vi.fn(),
  changePassword: vi.fn(),
  listSessions: vi.fn(),
  signInEmail: vi.fn(),
  revokeSession: vi.fn(),
  revokeOtherSessions: vi.fn(),
  deleteCurrentUserAccount: vi.fn().mockResolvedValue(undefined),
  linkSocial: vi.fn(),
  listAccounts: vi.fn(),
  navigate: vi.fn(),
  useActiveOrganization: vi.fn(),
  useSession: vi.fn(),
  listMcpConnections: vi.fn(),
  revokeMcpConnection: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactRouter>();
  return {
    ...actual,
    createFileRoute: (_path: string) => (options: Record<string, unknown>) => ({
      options,
      useRouteContext: () => ({ googleSignInEnabled: mocks.googleEnabled }),
    }),
    useNavigate: () => mocks.navigate,
  };
});

vi.mock("#app/data/account-settings.ts", () => ({
  deleteCurrentUserAccount: mocks.deleteCurrentUserAccount,
}));

vi.mock("#app/data/mcp/connections.ts", () => ({
  listMcpConnections: mocks.listMcpConnections,
  revokeMcpConnection: mocks.revokeMcpConnection,
}));

vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: {
    updateUser: mocks.updateUser,
    changePassword: mocks.changePassword,
    listSessions: mocks.listSessions,
    signIn: { email: mocks.signInEmail },
    revokeSession: mocks.revokeSession,
    revokeOtherSessions: mocks.revokeOtherSessions,
    linkSocial: mocks.linkSocial,
    listAccounts: mocks.listAccounts,
    useActiveOrganization: mocks.useActiveOrganization,
    useSession: mocks.useSession,
  },
}));

import { Route as ProfileRoute } from "./profile";
import { Route as SecurityRoute } from "./security";

function session(id: string) {
  return {
    id,
    token: `secret-${id}`,
    userId: "test_user",
    userAgent: `Device ${id}`,
    ipAddress: "127.0.0.1",
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-02"),
    expiresAt: new Date("2099-01-01"),
  };
}

function renderPage(
  route: { options: { component?: unknown } } = SecurityRoute,
  { withConsentGate = true } = {},
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const Component = route.options.component as React.ComponentType;
  render(
    <QueryClientProvider client={client}>
      {withConsentGate ? (
        <ConsentGate initialConsent="denied">
          <Component />
        </ConsentGate>
      ) : (
        <Component />
      )}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.googleEnabled = true;
  for (const mutation of [
    mocks.updateUser,
    mocks.changePassword,
    mocks.revokeSession,
    mocks.revokeOtherSessions,
  ]) {
    mutation.mockResolvedValue({ data: {}, error: null });
  }
  mocks.listSessions.mockResolvedValue({
    data: [session("current")],
    error: null,
  });
  mocks.deleteCurrentUserAccount.mockResolvedValue(undefined);
  mocks.listMcpConnections.mockResolvedValue([]);
  mocks.revokeMcpConnection.mockResolvedValue(undefined);
  mocks.linkSocial.mockResolvedValue({ data: null, error: null });
  mocks.listAccounts.mockResolvedValue({
    data: [{ providerId: "credential" }],
    error: null,
  });
  mocks.useSession.mockReturnValue({
    data: {
      user: { id: "test_user", name: "Test User", email: "test@example.com" },
      session: { id: "current" },
    },
  });
  mocks.useActiveOrganization.mockReturnValue({
    data: {
      id: "test_org",
      name: "Test Org",
      members: [{ userId: "test_user", role: "member" }],
    },
  });
});

describe("Account settings", () => {
  it("shows privacy preferences with a consent gate", () => {
    renderPage(ProfileRoute);
    expect(screen.getByText("Privacy preferences")).toBeInTheDocument();
  });

  it("hides privacy preferences without a consent gate", () => {
    renderPage(ProfileRoute, { withConsentGate: false });
    expect(screen.queryByText("Privacy preferences")).not.toBeInTheDocument();
  });

  it("edits the display name, retains the draft after failure, and keeps email read-only", async () => {
    const user = userEvent.setup();
    mocks.updateUser.mockResolvedValueOnce({
      error: { message: "Could not save" },
    });
    renderPage(ProfileRoute);
    expect(screen.getByRole("heading", { name: "Profile" })).toBeInTheDocument();
    expect(screen.queryByText("GitHub Connection")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manage GitHub" })).not.toBeInTheDocument();
    const name = screen.getByLabelText("Name");
    expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Save profile" })).toBeDisabled();
    await user.clear(name);
    await user.type(name, "  New Name  ");
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(await screen.findByText("Could not save")).toBeVisible();
    expect(name).toHaveValue("  New Name  ");
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(await screen.findByText("Profile saved.")).toBeVisible();
    expect(mocks.updateUser).toHaveBeenLastCalledWith({ name: "New Name" });
  });

  it("validates password confirmation and keeps sessions signed in after changing the password", async () => {
    const user = userEvent.setup();
    mocks.changePassword.mockResolvedValueOnce({
      error: { message: "Current password is incorrect" },
    });
    renderPage();
    const current = await screen.findByLabelText("Current password");
    const password = screen.getByLabelText("New password");
    const confirmation = screen.getByLabelText("Confirm new password");
    await user.type(current, "old-password");
    await user.type(password, "new-password");
    await user.type(confirmation, "different-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("New passwords do not match.")).toBeVisible();
    expect(mocks.changePassword).not.toHaveBeenCalled();
    await user.clear(confirmation);
    await user.type(confirmation, "new-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("Current password is incorrect")).toBeVisible();
    expect(current).toHaveValue("old-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("Password changed.")).toBeVisible();
    expect(mocks.changePassword).toHaveBeenLastCalledWith({
      currentPassword: "old-password",
      newPassword: "new-password",
      revokeOtherSessions: false,
    });
    for (const input of [current, password, confirmation]) expect(input).toHaveValue("");
    expect(mocks.revokeSession).not.toHaveBeenCalled();
    expect(mocks.revokeOtherSessions).not.toHaveBeenCalled();
  });

  it("revokes individual and remaining sessions, refreshes the list, and preserves the current session", async () => {
    const user = userEvent.setup();
    mocks.listSessions.mockResolvedValue({
      data: [session("current"), session("other"), session("cli")],
      error: null,
    });
    mocks.revokeSession.mockImplementation(async () => {
      mocks.listSessions.mockResolvedValue({
        data: [session("current"), session("cli")],
        error: null,
      });
      return { error: null };
    });
    mocks.revokeOtherSessions.mockImplementation(async () => {
      mocks.listSessions.mockResolvedValue({
        data: [session("current")],
        error: null,
      });
      return { error: null };
    });
    renderPage();
    const current = (await screen.findByText("Current session")).closest("li");
    if (!current) throw new Error("Current session row is missing");
    expect(within(current).queryByRole("button")).not.toBeInTheDocument();
    const other = screen.getByText("Device other").closest("li");
    if (!other) throw new Error("Other session row is missing");
    await user.click(within(other).getByRole("button", { name: "Sign out session" }));
    expect(mocks.revokeSession).toHaveBeenCalledWith({ token: "secret-other" });
    await waitFor(() => expect(screen.queryByText("Device other")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Sign out other sessions" }));
    expect(mocks.revokeOtherSessions).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByText("Device cli")).not.toBeInTheDocument());
    expect(screen.getByText("Current session")).toBeVisible();
    expect(screen.getByRole("button", { name: "Sign out other sessions" })).toBeDisabled();
    expect(document.body.innerHTML).not.toContain("secret-");
  });

  it("signs in again in place when the session is too old to list sessions", async () => {
    const user = userEvent.setup();
    mocks.listSessions.mockResolvedValueOnce({
      error: { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
    });
    mocks.signInEmail.mockImplementation(async () => {
      mocks.listSessions.mockResolvedValue({
        data: [session("current"), session("fresh")],
        error: null,
      });
      return { data: {}, error: null };
    });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Sign in again" }));
    await user.type(screen.getByLabelText("Password"), "hunter22");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(mocks.signInEmail).toHaveBeenCalledWith({
      email: "test@example.com",
      password: "hunter22",
    });
    expect(await screen.findByText("Device fresh")).toBeVisible();
    expect(mocks.revokeSession).toHaveBeenCalledWith({ token: "secret-current" });
  });

  it("keeps sessions visible after a failed revocation and lets users retry a failed session load", async () => {
    const user = userEvent.setup();
    mocks.listSessions.mockResolvedValueOnce({
      error: { message: "Could not load" },
    });
    mocks.listSessions.mockResolvedValue({
      data: [session("current"), session("other")],
      error: null,
    });
    mocks.revokeSession.mockResolvedValueOnce({
      error: { message: "Could not sign out" },
    });
    renderPage();
    expect(await screen.findByText(/Could not load sessions: Could not load/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await user.click(await screen.findByRole("button", { name: "Sign out session" }));
    expect(await screen.findByText("Could not sign out")).toBeVisible();
    expect(screen.getByText("Device other")).toBeVisible();
  });

  it("hides Google linking when unconfigured", async () => {
    mocks.googleEnabled = false;
    renderPage();
    await screen.findByLabelText("Current password");
    expect(screen.queryByText("Google Connection")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Google" })).not.toBeInTheDocument();
    expect(mocks.linkSocial).not.toHaveBeenCalled();
  });

  it("links Google accounts when configured", async () => {
    const user = userEvent.setup();
    mocks.googleEnabled = true;
    renderPage();
    await screen.findByLabelText("Current password");
    await user.click(screen.getByRole("button", { name: "Connect Google" }));
    expect(mocks.linkSocial).toHaveBeenCalledWith({
      callbackURL: "/settings/account/security",
      provider: "google",
    });
  });

  it("shows linked Google accounts without offering a local password", async () => {
    mocks.listAccounts.mockResolvedValue({
      data: [{ providerId: "google" }],
      error: null,
    });
    renderPage();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Linked" })).toBeDisabled();
    expect(screen.getByText("Your password is managed by your sign-in provider.")).toBeVisible();
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    expect(mocks.changePassword).not.toHaveBeenCalled();
  });

  it("deletes the account without an active organization and shows the server's ownership block", async () => {
    const user = userEvent.setup();
    mocks.useActiveOrganization.mockReturnValue({ data: null });
    mocks.deleteCurrentUserAccount.mockRejectedValueOnce(
      new Error(
        "You can't delete your account while you are an owner of a workspace. Transfer ownership of: Acme.",
      ),
    );
    renderPage(ProfileRoute);

    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await user.type(screen.getByLabelText("Confirmation"), "DELETE");
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));

    expect(await screen.findByRole("alert", { name: "" })).toHaveTextContent(
      "You can't delete your account while you are an owner of a workspace. Transfer ownership of: Acme.",
    );
    expect(mocks.navigate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => {
      expect(mocks.deleteCurrentUserAccount).toHaveBeenLastCalledWith({
        data: { confirmation: "DELETE" },
      });
    });
    expect(mocks.deleteCurrentUserAccount).toHaveBeenCalledTimes(2);
  });

  it("lists connected MCP clients and revokes one after confirmation", async () => {
    const user = userEvent.setup();
    const claude = {
      consentId: "consent-1",
      clientId: "client-1",
      clientName: "Claude",
      destination: { kind: "app", address: "claude.ai" },
      organization: { id: "test_org", name: "Test Org" },
      scopes: ["observability:read", "offline_access"],
      connectedAt: new Date("2026-11-01T10:00:00Z"),
    };
    mocks.listMcpConnections.mockResolvedValue([claude]);
    mocks.revokeMcpConnection.mockImplementation(async () => {
      mocks.listMcpConnections.mockResolvedValue([]);
    });
    renderPage();

    const row = (await screen.findByText("Claude")).closest("li")!;
    expect(row).toHaveTextContent("claude.ai");
    expect(row).toHaveTextContent("Test Org");
    expect(row).toHaveTextContent("Read your telemetry, Stay connected");

    await user.click(within(row).getByRole("button", { name: "Revoke" }));
    expect(mocks.revokeMcpConnection).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Revoke Claude?");
    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));

    expect(mocks.revokeMcpConnection).toHaveBeenCalledWith({ data: { consentId: "consent-1" } });
    expect(
      await screen.findByText("No MCP clients are connected.", { exact: false }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Connect an AI client" })).toHaveAttribute(
      "href",
      "https://everr.dev/docs/coding-agents/mcp-server",
    );
  });
});
