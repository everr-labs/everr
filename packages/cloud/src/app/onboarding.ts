import type { SessionOnboardingHookFactory } from "@everr/app/composition";
import { db } from "@everr/app/db/client";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { createAutomaticOrganizationSessionHook } from "../auto-org.server";
import { markOrganizationCreated } from "../organization-provisioning/continuation.server";

export const createSessionOnboardingHook: SessionOnboardingHookFactory = (createOrganization) =>
  createAutomaticOrganizationSessionHook(createOrganization, db, markOrganizationCreated);

export function createVerifiedSessionOnboardingPlugin(
  createOrganization: Parameters<SessionOnboardingHookFactory>[0],
  database = db,
): BetterAuthPlugin {
  const onboard = createAutomaticOrganizationSessionHook(
    createOrganization,
    database,
    markOrganizationCreated,
  );
  return {
    id: "verified-session-onboarding",
    hooks: {
      after: [
        {
          matcher: ({ path }) => path === "/verify-email",
          handler: createAuthMiddleware(async (ctx) => {
            // Better Auth reissues the same session cookie during verification
            // if the browser was already signed in as this user.
            const previous = ctx.context.session;
            const verified = ctx.context.newSession;
            if (
              !previous ||
              !verified?.user.emailVerified ||
              previous.user.id !== verified.user.id ||
              previous.session.id !== verified.session.id
            )
              return;
            const { id, userId, activeOrganizationId } = verified.session;
            await onboard(
              {
                id,
                userId,
                activeOrganizationId:
                  typeof activeOrganizationId === "string" ? activeOrganizationId : null,
              },
              ctx,
            );
          }),
        },
      ],
    },
  };
}
