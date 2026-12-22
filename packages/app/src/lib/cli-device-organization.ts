import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin, DBAdapterInstance, DBTransactionAdapter } from "better-auth";
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from "better-auth/api";
import {
  CLI_ACCOUNT_APPROVAL_HEADER,
  CLI_ACCOUNT_APPROVAL_VALUE,
  CLI_EXPECTED_USER_HEADER,
} from "#app/lib/cli-device-client.ts";
import {
  getActiveOrganizationIdFromAuthSession,
  getDeviceOrgIdFromScope,
  withDeviceOrgScope,
} from "#app/lib/device-org-scope.ts";

const CLI_ACCOUNT_CLIENT_ID = "everr-cli-v2";
const CLI_ACCOUNT_SESSION_PREFIX = "ecli_";
const CLI_ACCOUNT_SCOPE_PREFIX = "everr:account:";

type DeviceApproval = { account: boolean; organizationId: string | null };
type DeviceCodeRecord = {
  id: string;
  clientId: string | null;
  userId: string | null;
  scope: string | null;
};

const deviceApprovalContext = new AsyncLocalStorage<{
  approval?: DeviceApproval;
  redemption?: DeviceApproval;
}>();

export function runWithDeviceApprovalContext<T>(fn: () => T): T {
  return deviceApprovalContext.run({}, fn);
}

export function getCapturedDeviceApproval(): DeviceApproval | undefined {
  return deviceApprovalContext.getStore()?.redemption;
}

export function isCliAccountSession(sessionToken: string): boolean {
  return sessionToken.startsWith(CLI_ACCOUNT_SESSION_PREFIX);
}

export function cliAccountSessionToken(sessionToken: string): string {
  return CLI_ACCOUNT_SESSION_PREFIX + sessionToken;
}

// The device request can provide arbitrary scopes, including on an older
// replica. Authenticate the marker and bind it to this approved row and user.
function accountApprovalMarker(secret: string, record: DeviceCodeRecord) {
  const digest = createHmac("sha256", secret)
    .update(JSON.stringify([CLI_ACCOUNT_SCOPE_PREFIX, record.id, record.userId]))
    .digest("base64url");
  return CLI_ACCOUNT_SCOPE_PREFIX + digest;
}

function hasAccountApproval(secret: string, record: DeviceCodeRecord): boolean {
  if (record.clientId !== CLI_ACCOUNT_CLIENT_ID || !record.userId || !record.scope) return false;
  const marker = Buffer.from(accountApprovalMarker(secret, record));
  const scope = Buffer.from(record.scope);
  return scope.length === marker.length && timingSafeEqual(scope, marker);
}

export function cliDeviceOrganizationPlugin() {
  return {
    id: "cli-device-organization",
    hooks: {
      before: [
        {
          // A legacy device and a browser session have the same database shape.
          // Only browser cookies may change that session's organization, claim
          // another device, or obtain a refreshed browser session over HTTP.
          matcher: ({ request, path }) => {
            if (!request || !/^Bearer /i.test(request.headers.get("authorization") ?? "")) {
              return false;
            }
            return (
              path === "/get-session" ||
              path === "/device" ||
              path === "/device/approve" ||
              path === "/device/deny" ||
              (path ?? "").startsWith("/organization/")
            );
          },
          handler: createAuthMiddleware(async () => {
            throw new APIError("FORBIDDEN", {
              message: "Sign in through the browser to continue.",
            });
          }),
        },
        {
          matcher: ({ path }) =>
            path === "/device" || path === "/device/approve" || path === "/device/deny",
          handler: createAuthMiddleware(async (context) => {
            // GET /device claims the code. The browser cookie can change before
            // that request or between the claim and the final decision.
            const session = await getAuthoritativeSessionFromCtx(context);
            const headers = context.request?.headers ?? context.headers;
            if (!session || headers?.get(CLI_EXPECTED_USER_HEADER) !== session.user.id) {
              throw new APIError("PRECONDITION_FAILED", {
                error: "access_denied",
                error_description:
                  "We couldn't confirm the signed-in account. Reload this page and check the account before trying again.",
              });
            }
            if (context.path !== "/device/approve") return;
            const store = deviceApprovalContext.getStore();
            if (!store) return;
            store.approval = {
              account: headers?.get(CLI_ACCOUNT_APPROVAL_HEADER) === CLI_ACCOUNT_APPROVAL_VALUE,
              organizationId: getActiveOrganizationIdFromAuthSession(session),
            };
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

export function cliDeviceOrganizationAdapter(
  factory: DBAdapterInstance,
  secret: string,
): DBAdapterInstance {
  const wrap = (adapter: DBTransactionAdapter): DBTransactionAdapter => ({
    ...adapter,
    async update<T>(input: Parameters<DBTransactionAdapter["update"]>[0]): Promise<T | null> {
      const { model, where, update } = input;
      if (model !== "deviceCode" || (update.status !== "approved" && update.status !== "denied"))
        return adapter.update<T>(input);

      const approval = deviceApprovalContext.getStore()?.approval;
      let scope: string | undefined;
      if (approval && update.status === "approved") {
        const record = await adapter.findOne<DeviceCodeRecord>({ model, where });
        if (record)
          scope =
            approval.account && record.clientId === CLI_ACCOUNT_CLIENT_ID
              ? accountApprovalMarker(secret, record)
              : withDeviceOrgScope(record.scope, approval.organizationId);
      }

      // Better Auth already checked the browser session and the code. Bind
      // the proof in the same write as the pending-to-approved transition.
      const result = await adapter.incrementOne<T>({
        model,
        where: [
          ...where,
          { field: "status", value: "pending" },
          { field: "userId", value: update.userId },
          { field: "expiresAt", operator: "gt", value: new Date() },
        ],
        increment: {},
        set: scope === undefined ? update : { ...update, scope },
      });
      if (!result)
        throw new APIError("BAD_REQUEST", {
          error: "device_code_already_processed",
          error_description: "The device code is expired or has already been processed.",
        });
      return result;
    },
    async consumeOne<T>(
      input: Parameters<DBTransactionAdapter["consumeOne"]>[0],
    ): Promise<T | null> {
      const record = await adapter.consumeOne<T & DeviceCodeRecord>(input);
      const store = deviceApprovalContext.getStore();
      if (store && record && input.model === "deviceCode")
        store.redemption = {
          account: hasAccountApproval(secret, record),
          organizationId: getDeviceOrgIdFromScope(record.scope),
        };
      return record;
    },
  });
  return (options) => {
    const adapter = factory(options);
    return {
      ...wrap(adapter),
      transaction: (run) => adapter.transaction((transaction) => run(wrap(transaction))),
    };
  };
}
