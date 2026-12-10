import { auth, requireEmailVerification } from "#app/identity/server.ts";
import { AuthError, EMAIL_VERIFICATION_REQUIRED } from "#app/lib/auth-failure.ts";
import { resolveSessionOrganization } from "#app/lib/session-organization.server.ts";

async function getRequestSession(
  headers: Headers,
  { allowUnverified }: { allowUnverified: boolean },
) {
  const session = await auth.api.getSession({ headers });
  if (!session?.user || !session.session) return null;
  if (requireEmailVerification && !session.user.emailVerified) {
    if (!allowUnverified) throw new AuthError(EMAIL_VERIFICATION_REQUIRED, 403);
    return { ...session, session: { ...session.session, activeOrganizationId: null } };
  }
  const selection = await resolveSessionOrganization(session.session);
  if (!selection) return null;
  return {
    ...session,
    session: { ...session.session, ...selection },
  };
}

export function getSession({ headers }: { headers: Headers }) {
  return getRequestSession(headers, { allowUnverified: false });
}

/** The root route needs the signed-in identity to send users to verification. */
export function getRootSession({ headers }: { headers: Headers }) {
  return getRequestSession(headers, { allowUnverified: true });
}
