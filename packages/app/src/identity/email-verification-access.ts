import { APIError } from "better-auth/api";

const VERIFICATION_EXEMPT_PATHS = new Set([
  "/verify-email",
  "/send-verification-email",
  "/request-password-reset",
  "/reset-password/:token",
  "/reset-password",
  "/sign-out",
  // Public authentication entry points keep handling sign-in, signup and callbacks.
  "/sign-in/email",
  "/sign-in/social",
  "/sign-up/email",
  "/callback/:id",
  // The provider validates the OAuth request and redirects it to verification.
  "/oauth2/authorize",
  "/oauth2/continue",
  "/oauth2/end-session",
  "/oauth2/end-session/confirm",
  // Client protocol requests carry their own credentials. Token exchanges have
  // separate checks for the grant's user, even without a browser session.
  "/oauth2/token",
  "/oauth2/introspect",
  "/oauth2/revoke",
  "/oauth2/userinfo",
  "/device/code",
  "/device/token",
]);

export const emailVerificationHttpSessionCheck = {
  matches: (path: string) => !VERIFICATION_EXEMPT_PATHS.has(path),
  assert(path: string, session: { user: { emailVerified: boolean } } | null) {
    if (!session || session.user.emailVerified) return;

    const protocolMessage =
      path === "/oauth2/consent"
        ? "Verify your email address before authorizing this client."
        : path === "/device" || path.startsWith("/device/")
          ? "Verify your email address before authorizing this device."
          : undefined;
    throw new APIError("FORBIDDEN", {
      code: "EMAIL_NOT_VERIFIED",
      message: protocolMessage ?? "Verify your email address to continue.",
      ...(protocolMessage && { error: "access_denied", error_description: protocolMessage }),
    });
  },
};
