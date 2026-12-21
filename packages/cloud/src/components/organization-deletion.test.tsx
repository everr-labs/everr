import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  memberRole: "owner",
  deleteOrganization: vi.fn(),
  applyAccessChange: vi.fn(),
}));
vi.mock("@everr/app/identity/client", () => ({
  authClient: {
    organization: { delete: mocks.deleteOrganization },
    $store: { notify: vi.fn() },
  },
}));
vi.mock("@everr/app/lib/route-access-cache", () => ({
  applyAccessChange: mocks.applyAccessChange,
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({}),
  useRouteContext: () => ({
    organization: { id: "org_1", name: "Acme" },
    memberRole: mocks.memberRole,
  }),
}));

import { OrganizationDeletion } from "./organization-deletion";

function renderCard() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <OrganizationDeletion />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.memberRole = "owner";
  mocks.deleteOrganization.mockReset().mockResolvedValue({ data: {}, error: null });
  mocks.applyAccessChange.mockReset();
});

it("is not offered to admins", () => {
  mocks.memberRole = "admin";
  renderCard();
  expect(screen.queryByRole("button", { name: "Delete organization" })).not.toBeInTheDocument();
});

it("deletes the organization once its name is typed and leaves its settings", async () => {
  const user = userEvent.setup();
  renderCard();

  await user.click(screen.getByRole("button", { name: "Delete organization" }));
  const confirm = screen.getByRole("button", { name: "Delete permanently" });
  await user.type(screen.getByLabelText("Organization name"), "acme");
  expect(confirm).toBeDisabled();
  await user.clear(screen.getByLabelText("Organization name"));
  await user.type(screen.getByLabelText("Organization name"), "Acme");
  await user.click(confirm);

  await waitFor(() => expect(mocks.applyAccessChange).toHaveBeenCalled());
  expect(mocks.deleteOrganization).toHaveBeenCalledWith({ organizationId: "org_1" });
  expect(mocks.applyAccessChange.mock.calls[0][2]).toBe("/");
});

it("shows why the organization cannot be deleted", async () => {
  const user = userEvent.setup();
  mocks.deleteOrganization.mockResolvedValue({
    data: null,
    error: { message: "Organizations connected to billing cannot be deleted yet." },
  });
  renderCard();

  await user.click(screen.getByRole("button", { name: "Delete organization" }));
  await user.type(screen.getByLabelText("Organization name"), "Acme");
  await user.click(screen.getByRole("button", { name: "Delete permanently" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Organizations connected to billing cannot be deleted yet.",
  );
  expect(mocks.applyAccessChange).not.toHaveBeenCalled();
});
