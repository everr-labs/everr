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

async function getCliSession(headers: Headers) {
  // CLI credentials must keep their issued scope. Browser session recovery can
  // select another organization after the original membership is removed.
  const resolved = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  if (!resolved?.session || !resolved.user) throw new AuthError("Unauthenticated", 401);

  const { session, user } = resolved;
  const accountSession = isCliAccountSession(session.token);
  if (accountSession) return { user, legacyOrganizationId: null };
  if (!session.activeOrganizationId) {
    throw new AuthError("No active organization for this login. Run everr cloud login again", 403);
  }
  return { user, legacyOrganizationId: session.activeOrganizationId };
}

export async function getCliAccount(headers: Headers) {
  const { user, legacyOrganizationId } = await getCliSession(headers);
  await assertCliInstallationReady();

  let organizations;
  if (legacyOrganizationId === null) {
    organizations = await db
      .select({ id: organization.id, name: organization.name })
      .from(organization)
      .innerJoin(member, eq(member.organizationId, organization.id))
      .where(eq(member.userId, user.id))
      .orderBy(organization.name, organization.id);
  } else {
    const membership = await findOrganizationForMember(db, user.id, legacyOrganizationId);
    organizations = membership ? [{ id: membership.id, name: membership.name }] : [];
  }
  return {
    userId: user.id,
    name: user.name || user.email,
    email: user.email,
    organizations,
    legacyOrganizationId,
  };
}

export async function resolveCliOrganization(headers: Headers, targetOrganizationId?: string) {
  const { user, legacyOrganizationId } = await getCliSession(headers);
  await assertCliInstallationReady();

  const organizationId = targetOrganizationId ?? legacyOrganizationId;
  if (organizationId === null) {
    throw new AuthError(
      "Select an organization using a CLI version that supports organization selection",
      403,
    );
  }
  if (legacyOrganizationId !== null && organizationId !== legacyOrganizationId) {
    throw new AuthError(
      "This login is limited to its original organization. Run everr cloud login again",
      403,
    );
  }

  const membership = await findOrganizationForMember(db, user.id, organizationId);
  if (!membership) {
    throw new AuthError(
      targetOrganizationId === undefined
        ? "Not a member of the active organization"
        : `Not a member of organization "${organizationId}". Contact your administrator for an invitation`,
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
  return async ({ request, params }: { request: Request; params: Params & { orgId?: string } }) => {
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
