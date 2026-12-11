import { beforeEach, expect, it, vi } from "vite-plus/test";
import {
  CLI_ACCOUNT_APPROVAL_HEADER,
  CLI_ACCOUNT_APPROVAL_VALUE,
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

import { approveDevice, denyDevice } from "./device-auth";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.verify.mockResolvedValue({ data: {} });
  mocks.approve.mockResolvedValue({ data: { success: true } });
  mocks.deny.mockResolvedValue({ data: { success: true } });
});

it("verifies the code before sending explicit account approval", async () => {
  expect(await approveDevice("ABCD1234")).toEqual({ ok: true });
  expect(mocks.verify).toHaveBeenCalledWith({ query: { user_code: "ABCD1234" } });
  expect(mocks.approve).toHaveBeenCalledWith({
    userCode: "ABCD1234",
    fetchOptions: { headers: { [CLI_ACCOUNT_APPROVAL_HEADER]: CLI_ACCOUNT_APPROVAL_VALUE } },
  });
  expect(mocks.verify.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.approve.mock.invocationCallOrder[0],
  );
});

it("does not approve when code verification fails", async () => {
  mocks.verify.mockResolvedValue({
    error: { error_description: "Invalid or expired code" },
  });

  expect(await approveDevice("INVALID")).toEqual({
    ok: false,
    message: "Invalid or expired code",
  });
  expect(mocks.approve).not.toHaveBeenCalled();
});

it("verifies and denies the code", async () => {
  expect(await denyDevice("ABCD1234")).toEqual({ ok: true });
  expect(mocks.verify).toHaveBeenCalledWith({ query: { user_code: "ABCD1234" } });
  expect(mocks.deny).toHaveBeenCalledWith({ userCode: "ABCD1234" });
});
