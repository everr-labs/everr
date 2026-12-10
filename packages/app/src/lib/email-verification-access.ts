import { redirect } from "@tanstack/react-router";
import { emailVerificationPath } from "#app/common/email-verification.ts";
import { mcpConsentPath } from "#app/common/mcp-consent.ts";
import { returnToSchema } from "#app/common/return-to.ts";

const verificationPages = new Set([
  emailVerificationPath,
  "/auth/forgot-password",
  "/auth/reset-password",
]);

type VerificationContext = {
  requireEmailVerification: boolean;
  session: { user: { emailVerified: boolean } } | null;
};

export function needsEmailVerification({ requireEmailVerification, session }: VerificationContext) {
  return requireEmailVerification && !!session && !session.user.emailVerified;
}

export function requireVerifiedEmailForPage(
  context: VerificationContext,
  location: { pathname: string; href: string; search: Record<string, unknown> },
  rawSearch?: string,
) {
  if (!needsEmailVerification(context)) return;
  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  if (verificationPages.has(path)) return;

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
