import { beforeEach, expect, it, vi } from "vite-plus/test";
import {
  CLI_ACCOUNT_APPROVAL_HEADER,
  CLI_ACCOUNT_APPROVAL_VALUE,
  CLI_EXPECTED_USER_HEADER,
} from "#app/lib/cli-device-client.ts";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  approve: vi.fn(),
  deny: vi.fn(),
}));

vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: {
    device: Object.assign(mocks.verify, {
      approve: mocks.approve,
      deny: mocks.deny,
    }),
  },
}));

import { decideDevice } from "./device-auth";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.verify.mockResolvedValue({ data: {} });
  mocks.approve.mockResolvedValue({ data: { success: true } });
  mocks.deny.mockResolvedValue({ data: { success: true } });
});

it.each(["approve", "deny"] as const)(
  "binds verification and %s to the displayed account",
  async (action) => {
    expect(await decideDevice(action, "ABCD1234", "user-a")).toEqual({ ok: true });
    const headers = { [CLI_EXPECTED_USER_HEADER]: "user-a" };
    expect(mocks.verify).toHaveBeenCalledWith({
      query: { user_code: "ABCD1234" },
      fetchOptions: { headers },
    });
    expect(mocks[action]).toHaveBeenCalledWith({
      userCode: "ABCD1234",
      fetchOptions: {
        headers:
          action === "approve"
            ? { ...headers, [CLI_ACCOUNT_APPROVAL_HEADER]: CLI_ACCOUNT_APPROVAL_VALUE }
            : headers,
      },
    });
    expect(mocks.verify.mock.invocationCallOrder[0]).toBeLessThan(
      mocks[action].mock.invocationCallOrder[0],
    );
  },
);

it("does not approve when code verification fails", async () => {
  mocks.verify.mockResolvedValue({
    error: { status: 400, error_description: "Invalid or expired code" },
  });

  expect(await decideDevice("approve", "INVALID", "user-a")).toEqual({
    ok: false,
    message: "Invalid or expired code",
    reload: false,
  });
  expect(mocks.approve).not.toHaveBeenCalled();
});

it.each(["verify", "approve", "deny"] as const)(
  "requires a reload on account mismatch during %s",
  async (step) => {
    mocks[step].mockResolvedValue({
      error: { status: 412, error_description: "Reload and check the account." },
    });
    expect(await decideDevice(step === "deny" ? "deny" : "approve", "ABCD1234", "user-a")).toEqual({
      ok: false,
      message: "Reload and check the account.",
      reload: true,
    });
  },
);
