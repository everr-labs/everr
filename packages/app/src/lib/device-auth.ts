import { authClient } from "#app/lib/auth-client.ts";
import {
  CLI_ACCOUNT_APPROVAL_HEADER,
  CLI_ACCOUNT_APPROVAL_VALUE,
  CLI_EXPECTED_USER_HEADER,
} from "#app/lib/cli-device-client.ts";

type DeviceActionResult = { ok: true } | { ok: false; message: string; reload: boolean };

function deviceError(
  error: { status: number; error_description?: string } | null,
  fallback: string,
): DeviceActionResult {
  return {
    ok: false,
    message: error?.error_description ?? fallback,
    reload: error?.status === 412,
  };
}

export async function decideDevice(
  action: "approve" | "deny",
  userCode: string,
  expectedUserId: string,
): Promise<DeviceActionResult> {
  const headers = { [CLI_EXPECTED_USER_HEADER]: expectedUserId };
  // Better Auth requires the same account to claim the code before deciding.
  const verification = await authClient.device({
    query: { user_code: userCode },
    fetchOptions: { headers },
  });
  if (verification.error) {
    return deviceError(verification.error, "Could not verify the device code.");
  }

  const result =
    action === "approve"
      ? await authClient.device.approve({
          userCode,
          fetchOptions: {
            headers: { ...headers, [CLI_ACCOUNT_APPROVAL_HEADER]: CLI_ACCOUNT_APPROVAL_VALUE },
          },
        })
      : await authClient.device.deny({ userCode, fetchOptions: { headers } });
  if (result.error || !result.data?.success) {
    return deviceError(result.error, `Could not ${action} the device.`);
  }
  return { ok: true };
}
