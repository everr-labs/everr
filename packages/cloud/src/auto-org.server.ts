import { getOrganizationCreationVerification } from "@everr/app/common/email-verification";
import { type Database, db } from "@everr/app/db/client";
import { invitation, member, session as sessionTable, user } from "@everr/app/db/schema";
import { exceptionAttributes, serverLogger } from "@everr/app/telemetry/logger";
import type { GenericEndpointContext } from "better-auth";
import { getOAuthState } from "better-auth/api";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { deriveOrgName, generateOrgSlug } from "./common/organization-name";
import { proOrganizationCheckout } from "./db/schema";
import { lockOrganizationOwnership } from "./organization-lock.server";

type CreateAutomaticOrganization = (body: {
  name: string;
  slug: string;
  userId: string;
}) => Promise<{ id: string } | null>;

// Better Auth runs session after-hooks after the signup transaction commits.
// The ownership check and organization creation can then see the new user.
export function createAutomaticOrganizationSessionHook(
  createOrganization: CreateAutomaticOrganization,
  database: Database = db,
  onCreated?: (
    session: { id: string; activeOrganizationId: string },
    context: GenericEndpointContext | null,
  ) => Promise<void>,
) {
  return async (
    session: {
      id: string;
      userId: string;
      activeOrganizationId?: string | null;
    },
    context: GenericEndpointContext | null = null,
  ) => {
    if (session.activeOrganizationId) return;
    try {
      // Verification started from the creation form must leave the plan choice to the user.
      const callback =
        context?.path === "/verify-email" ? context.query?.callbackURL : context?.body?.callbackURL;
      if (getOrganizationCreationVerification(callback)) return;
      if (
        context?.path?.startsWith("/callback/") &&
        getOrganizationCreationVerification((await getOAuthState())?.callbackURL)
      )
        return;

      let createdOrganizationId: string | undefined;
      const activeOrganizationId = await ensureAutomaticOrganization(
        session.userId,
        async (body) => {
          const created = await createOrganization(body);
          createdOrganizationId = created?.id;
          return created;
        },
        database,
      );
      if (!activeOrganizationId) return;
      const selected = await database
        .update(sessionTable)
        .set({ activeOrganizationId })
        .where(
          and(
            eq(sessionTable.id, session.id),
            eq(sessionTable.userId, session.userId),
            isNull(sessionTable.activeOrganizationId),
            gt(sessionTable.expiresAt, new Date()),
          ),
        )
        .returning({ id: sessionTable.id });
      if (selected.length > 0) session.activeOrganizationId = activeOrganizationId;
      if (createdOrganizationId === activeOrganizationId)
        await onCreated?.({ id: session.id, activeOrganizationId }, context);
    } catch (error) {
      serverLogger.error("auto_org.create_personal_org.failed", {
        ...exceptionAttributes(error),
        "user.id": session.userId,
      });
    }
  };
}

export async function ensureAutomaticOrganization(
  userId: string,
  createOrganization: CreateAutomaticOrganization,
  database: Database = db,
): Promise<string | null> {
  return database.transaction(async (tx) => {
    await lockOrganizationOwnership(tx, userId);

    const [userRecord] = await tx
      .select({ name: user.name, email: user.email, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!userRecord?.emailVerified) return null;

    // A completing checkout adds its membership before marking the intent
    // complete. Read the intent first so one of those two records is visible.
    const [pendingCheckout] = await tx
      .select({ id: proOrganizationCheckout.orgId })
      .from(proOrganizationCheckout)
      .where(
        and(
          eq(proOrganizationCheckout.ownerId, userId),
          isNull(proOrganizationCheckout.completedAt),
        ),
      )
      .limit(1);

    // Another sign-in, explicit creation, or downgrade may have added a
    // membership while this request waited for the ownership lock.
    const memberships = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId))
      .limit(2);
    if (memberships.length > 0) {
      return memberships.length === 1 ? memberships[0].organizationId : null;
    }
    if (pendingCheckout) return null;

    // Invited users should join their destination instead of getting an
    // unrelated personal organization during sign-in.
    const pendingInvitations = await tx
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(sql<string>`lower(${invitation.email})`, userRecord.email.toLowerCase()),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (pendingInvitations.length > 0) return null;

    // Better Auth writes through its own connection. Keep the ownership lock
    // until both the organization and its owner membership have been created.
    const created = await createOrganization({
      name: deriveOrgName(userRecord.name, userRecord.email),
      slug: generateOrgSlug(),
      userId,
    });
    return created?.id ?? null;
  });
}
