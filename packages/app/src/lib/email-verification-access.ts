import { redirect } from "@tanstack/react-router";
import { emailVerificationPath } from "#app/common/email-verification.ts";
import { mcpConsentPath } from "#app/common/mcp-consent.ts";
import { returnToSchema } from "#app/common/return-to.ts";

function pagePath(pathname: string) {
  return pathname.replace(/\/+$/, "").toLowerCase();
}

export function isPasswordRecoveryPage(pathname: string) {
  const path = pagePath(pathname);
  return path === "/auth/forgot-password" || path === "/auth/reset-password";
}

export function requireVerifiedEmailForPage(
  context: {
    requireEmailVerification: boolean;
    session: { user: { emailVerified: boolean } } | null;
  },
  location: { pathname: string; href: string; search: Record<string, unknown> },
  rawSearch?: string,
) {
  if (!context.requireEmailVerification || !context.session || context.session.user.emailVerified)
    return;
  const path = pagePath(location.pathname);
  if (path === emailVerificationPath || isPasswordRecoveryPage(path)) return;

  // Entry routes wrap the real onward destination in returnTo. An explicit
  // creation request must also skip automatic Hobby provisioning after verification.
  const choosing = path === "/choose-organization";
  const creating = path === "/create-organization";
  let destination = choosing || creating ? location.search.returnTo : location.href;
  // OAuth signs the original query bytes, including repeated parameters.
  if (path === mcpConsentPath && rawSearch !== undefined) destination = mcpConsentPath + rawSearch;

  throw redirect({
    to: emailVerificationPath,
    search: {
      redirect: returnToSchema.parse(destination),
      ...(creating && { createOrganization: true }),
    },
    replace: true,
  });
}
