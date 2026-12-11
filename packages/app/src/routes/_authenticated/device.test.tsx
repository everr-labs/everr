import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(),
  approveDevice: vi.fn(),
  denyDevice: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useSearch: () => ({ user_code: "abcd1234" }),
    useRouteContext: () => ({ session: { user: { email: "cli@example.com" } } }),
  }),
}));
vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: { signOut: mocks.signOut },
}));
vi.mock("#app/lib/device-auth.ts", () => ({
  approveDevice: mocks.approveDevice,
  denyDevice: mocks.denyDevice,
}));

import { Route } from "./device";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.approveDevice.mockResolvedValue({ ok: true });
  mocks.denyDevice.mockResolvedValue({ ok: true });
});

function renderPage() {
  const Component = Route.options.component;
  if (!Component) throw new Error("Missing device page");
  return render(<Component />);
}

it("shows the account and device code and approves without choosing an organization", async () => {
  const user = userEvent.setup();
  renderPage();

  expect(screen.getByText("Signed in as cli@example.com")).toBeVisible();
  expect(screen.getByText("A B C D 1 2 3 4")).toBeVisible();
  expect(
    screen.getByText(/access to your organizations according to your permissions/),
  ).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Confirm" }));

  expect(mocks.approveDevice).toHaveBeenCalledWith("ABCD1234");
  expect(await screen.findByText("Device approved")).toBeVisible();
});

it("displays verification errors and lets the user retry", async () => {
  mocks.approveDevice.mockResolvedValueOnce({ ok: false, message: "The code expired." });
  const user = userEvent.setup();
  renderPage();

  await user.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The code expired.");
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText("Device approved")).toBeVisible();
});

it("denies the device request", async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(screen.getByRole("button", { name: "Deny" }));

  expect(mocks.denyDevice).toHaveBeenCalledWith("ABCD1234");
  expect(mocks.approveDevice).not.toHaveBeenCalled();
  expect(await screen.findByText("Request denied")).toBeVisible();
});

it("lets the user sign out from the approval page", async () => {
  mocks.signOut.mockResolvedValueOnce({ error: { message: "Sign-out failed" } });
  const user = userEvent.setup();
  renderPage();

  await user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(mocks.signOut).toHaveBeenCalledOnce();
  expect(await screen.findByRole("alert")).toHaveTextContent("Sign-out failed");
});
