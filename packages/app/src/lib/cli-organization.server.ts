import { entry } from "@composition/entry";
import { eq } from "drizzle-orm";
import { db } from "#app/db/client.ts";
import { member, organization } from "#app/db/schema/index.ts";
import { auth } from "#app/identity/server.ts";
import { mergeTelemetryIdentity } from "#app/telemetry/identity.ts";
import { isCliAccountSession } from "./cli-device-organization";
import { findOrganizationForMember } from "./organization-membership.server";
import { AuthError, assertOrganizationNotSuspended, authErrorResponse } from "./org-session.server";

export async function assertCliInstallationReady(): Promise<void> {
  // The standalone entry loader also checks that the database holds one workspace.
  if ((await entry.getEntryState?.())?.setupRequired) {
    throw new AuthError("Complete initial setup at /setup before using the CLI", 403);
  }
}

async function getCliUser(headers: Headers) {
  // Verify the stored session without running browser organization recovery.
  const resolved = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  if (!resolved?.session || !resolved.user) throw new AuthError("Unauthenticated", 401);
  if (!isCliAccountSession(resolved.session.token)) {
    throw new AuthError("CLI account session required. Run everr cloud login again", 401);
  }
  await assertCliInstallationReady();
  return resolved.user;
}

export async function getCliAccount(headers: Headers) {
  const user = await getCliUser(headers);
  const organizations = await db
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .innerJoin(member, eq(member.organizationId, organization.id))
    .where(eq(member.userId, user.id))
    .orderBy(organization.name, organization.id);
  return {
    userId: user.id,
    name: user.name || user.email,
    email: user.email,
    organizations,
  };
}

export async function resolveCliOrganization(headers: Headers, organizationId: string) {
  const user = await getCliUser(headers);
  const membership = await findOrganizationForMember(db, user.id, organizationId);
  if (!membership) {
    throw new AuthError(
      `Not a member of organization "${organizationId}". Contact your administrator for an invitation`,
      403,
    );
  }
  const { memberRole, ...organization } = membership;
  await assertOrganizationNotSuspended(organization.id);
  mergeTelemetryIdentity({ userId: user.id, organizationId: organization.id });
  return { user, organization, memberRole };
}

export type CliOrganizationContext = Awaited<ReturnType<typeof resolveCliOrganization>>;

export function withCliOrganization<Params>(
  handler: (args: {
    request: Request;
    params: Params;
    context: CliOrganizationContext;
  }) => Response | Promise<Response>,
) {
  return async ({ request, params }: { request: Request; params: Params & { orgId: string } }) => {
    let context: CliOrganizationContext;
    try {
      context = await resolveCliOrganization(request.headers, params.orgId);
    } catch (error) {
      if (error instanceof AuthError) return authErrorResponse(error);
      throw error;
    }
    return handler({ request, params, context });
  };
}
