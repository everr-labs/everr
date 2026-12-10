import type { Session, User } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { mergeTelemetryIdentity } from "./identity";

export type ResolvedSession = {
  session: Session & { activeOrganizationId?: unknown };
  user: User;
};

type SessionCheck = {
  matches(path: string): boolean;
  assert(path: string, session: ResolvedSession | null): void;
};

function attributeSession(resolved: ResolvedSession | null | undefined): void {
  // A valid signed cache identifies attempted credentials, not authorization.
  // Retain that identity even if a later database check rejects the session.
  if (!resolved || !(new Date(resolved.session.expiresAt).getTime() > Date.now())) return;
  mergeTelemetryIdentity({
    userId: resolved.user.id,
    organizationId:
      typeof resolved.session.activeOrganizationId === "string"
        ? resolved.session.activeOrganizationId
        : null,
  });
}

// Resolve through auth.api so Better Auth applies its bearer and cookie handling.
export function createIdentityAuthHooks(
  resolveSession: (
    headers: Headers,
    authoritative: boolean,
  ) => Promise<{ response: ResolvedSession | null; headers: Headers }>,
  httpSessionCheck?: SessionCheck,
) {
  return {
    before: createAuthMiddleware(async (ctx) => {
      // The resolver itself calls this endpoint. Its after hook attributes the result.
      if (ctx.path === "/get-session" || !ctx.headers) return;
      if (!ctx.headers.has("cookie") && !ctx.headers.has("authorization")) return;
      // Server calls can supply a Request for OAuth context but opt out of an HTTP response.
      const sessionCheck =
        ctx.request &&
        "asResponse" in ctx &&
        ctx.asResponse === true &&
        httpSessionCheck?.matches(ctx.path)
          ? httpSessionCheck
          : undefined;
      const result = resolveSession(ctx.headers, !!sessionCheck);
      const resolved = sessionCheck ? await result : await result.catch(() => null);
      if (!resolved) return;
      // Keep telemetry separate from authentication: a preloaded session can
      // bypass an endpoint's authoritative database check in Better Auth.
      attributeSession(resolved.response);
      sessionCheck?.assert(ctx.path, resolved.response);
      Object.assign(ctx.context, { telemetrySessionHeaders: resolved.headers });
    }),
    after: createAuthMiddleware(async (ctx) => {
      attributeSession(ctx.context.newSession ?? ctx.context.session);
      if (
        "telemetrySessionHeaders" in ctx.context &&
        ctx.context.telemetrySessionHeaders instanceof Headers
      ) {
        ctx.context.responseHeaders ??= new Headers();
        const responseHeaders = ctx.context.responseHeaders;
        // The endpoint's cookies take precedence, especially when signing out.
        const names = new Set(responseHeaders.getSetCookie().map((cookie) => cookie.split("=")[0]));
        for (const cookie of ctx.context.telemetrySessionHeaders.getSetCookie()) {
          if (!names.has(cookie.split("=")[0])) responseHeaders.append("set-cookie", cookie);
        }
      }
    }),
  };
}
