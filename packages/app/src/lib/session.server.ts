import { auth } from "#app/identity/server.ts";
import { resolveSessionOrganization } from "#app/lib/session-organization.server.ts";

export async function getSession({ headers }: { headers: Headers }) {
  // Browser recovery can persist a different active organization. CLI bearer
  // sessions must keep their issued scope and use the CLI resolver instead.
  if (/^Bearer /i.test(headers.get("authorization") ?? "")) return null;
  const session = await auth.api.getSession({ headers });
  if (!session?.user || !session.session) return null;
  const selection = await resolveSessionOrganization(session.session);
  if (!selection) return null;
  return {
    ...session,
    session: { ...session.session, ...selection },
  };
}
