import "@tanstack/react-start/server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac } from "node:crypto";
import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { bearer, jwt, organization as organizationPlugin } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, desc, eq, isNotNull, lte, sql } from "drizzle-orm";
import {
  buildEmailVerificationPath,
  emailVerificationCooldownSeconds,
  emailVerificationPath,
} from "#app/common/email-verification.ts";
import {
  INVITATION_EMAIL_HEADER,
  invitationIdFromRedirect,
  invitationUrl,
} from "#app/common/invitation.ts";
import { returnToSchema } from "#app/common/return-to.ts";
import type { ApplicationIdentity } from "#app/composition/identity.ts";
import type { Database } from "#app/db/database.ts";
import {
  member,
  session as sessionTable,
  user as userTable,
  verification,
} from "#app/db/schema/index.ts";
import { enforceIdentityPolicy } from "#app/identity/enforce-policy.ts";
import { membershipMutationPlugin, membershipOrganizationHooks } from "#app/identity/membership.ts";
import { selectSoleOrganization } from "#app/lib/auto-org.ts";
import { mcpResourceForBaseURL } from "#app/lib/mcp-resource.ts";
import {
  cliDeviceAuthorization,
  cliDeviceOrganizationPlugin,
  getCapturedDeviceOrganizationId,
  runWithDeviceOrgCapture,
} from "#app/lib/cli-device-organization.ts";
import type {
  sendInvitationEmail,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from "#app/lib/email.server.tsx";
import { createIdentityAuthHooks, type ResolvedSession } from "#app/telemetry/auth-identity.ts";
import { exceptionAttributes, serverLogger } from "#app/telemetry/logger.ts";
import { createAccountLifecycle } from "./account";
import { API_KEY_CONFIGS } from "./api-key-configs";
import { apiKeyServerOnlyWritesPlugin } from "./api-key-writes";
import type { EventPublisher } from "#app/composition/events.ts";
import type { IdentityEvent } from "./events";
import { identityLifecycleAdapter } from "./identity-adapter";
import { invitationVisibilityPlugin } from "./invitations";
import {
  isAllowedRedirectUri,
  mcpBlockedClientPlugin,
  type RedirectAllowlist,
} from "./mcp-redirects";

async function getMarkedDeviceOrganizationId(db: Database, session: { userId: string }) {
  // Captured by the /device/token before-hook (see cli-device-organization).
  const organizationId = getCapturedDeviceOrganizationId();
  if (!organizationId) {
    return null;
  }

  const membership = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, session.userId), eq(member.organizationId, organizationId)))
    .limit(1);

  return membership[0]?.organizationId ?? null;
}

// The org the user most recently had active, read off their latest session.
// A new login (notably CLI/device login) should land on the same org the user
// was last using instead of an arbitrary membership. `session.updatedAt` bumps
// whenever the active org changes, so the freshest session holds the current org.
async function getLastUsedOrganizationId(db: Database, session: { userId: string }) {
  const recentSession = await db
    .select({ organizationId: sessionTable.activeOrganizationId })
    .from(sessionTable)
    .where(
      and(eq(sessionTable.userId, session.userId), isNotNull(sessionTable.activeOrganizationId)),
    )
    .orderBy(desc(sessionTable.updatedAt))
    .limit(1);

  const candidateOrgId = recentSession[0]?.organizationId ?? null;
  if (!candidateOrgId) {
    return null;
  }

  // Reuse it only if the user is still a member of that org.
  const membership = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, session.userId), eq(member.organizationId, candidateOrgId)))
    .limit(1);

  return membership[0]?.organizationId ?? null;
}

// Extend the org plugin's default access-control statement with apiKey
// permissions so admins (not just owners) can manage org-scoped ingest keys.
// Without these, the apiKey plugin's permission check (`apiKey: [<action>]`)
// resolves to false for admins because better-auth's default org roles have
// no apiKey statement.
const orgStatement = {
  ...defaultStatements,
  apiKey: ["create", "read", "update", "delete"],
} as const;

const orgAc = createAccessControl(orgStatement);

const orgRoles = {
  owner: orgAc.newRole({
    ...ownerAc.statements,
    apiKey: ["create", "read", "update", "delete"],
  }),
  admin: orgAc.newRole({
    ...adminAc.statements,
    apiKey: ["create", "read", "update", "delete"],
  }),
  member: orgAc.newRole({
    ...memberAc.statements,
  }),
};

// The selected organization id, or undefined if none is active yet. Shared by
// the MCP postLogin hooks so "is an org selected?" is decided one way (treating
// an empty string as unselected).
const selectedOrgId = (activeOrganizationId: unknown): string | undefined =>
  typeof activeOrganizationId === "string" && activeOrganizationId.length > 0
    ? activeOrganizationId
    : undefined;

export interface IdentityDependencies {
  events: EventPublisher<IdentityEvent>;
  database: Database;
  baseURL: string;
  secret: string;
  socialProviders?: BetterAuthOptions["socialProviders"];
  mcpRedirectAllowlist: RedirectAllowlist;
  email: {
    enabled: boolean;
    sendInvitation: typeof sendInvitationEmail;
    sendPasswordReset: typeof sendPasswordResetEmail;
    sendVerification: typeof sendVerificationEmail;
  };
  canInviteMembers(this: void, organizationId: string): Promise<boolean>;
}

function emailVerificationUrl(url: string, trustedOrigins: readonly string[]) {
  const link = new URL(url);
  const callback = link.searchParams.get("callbackURL") ?? "/";
  const absolute = URL.canParse(callback) ? new URL(callback) : null;
  const trusted =
    absolute && trustedOrigins.some((origin) => new URL(origin).origin === absolute.origin);
  const destination = returnToSchema.parse(
    trusted ? `${absolute.pathname}${absolute.search}${absolute.hash}` : callback,
  );
  const path = destination.split(/[?#]/, 1)[0];
  link.searchParams.set(
    "callbackURL",
    path === emailVerificationPath ? destination : buildEmailVerificationPath(destination),
  );
  return link.toString();
}

async function claimVerificationEmail(db: Database, secret: string, recipient: string) {
  const digest = createHmac("sha256", secret).update(recipient.trim().toLowerCase()).digest("hex");
  const id = `everr:email-verification:${digest}`;
  // The verification table already expires transient identity state. Reserve
  // one row per recipient and claim delivery only after the previous window.
  const now = sql`clock_timestamp()`;
  const expiresAt = sql`${now} + make_interval(secs => ${emailVerificationCooldownSeconds})`;
  const [claimed] = await db
    .insert(verification)
    .values({ id, identifier: id, value: "", expiresAt })
    .onConflictDoUpdate({
      target: verification.id,
      set: { expiresAt, updatedAt: now },
      setWhere: lte(verification.expiresAt, now),
    })
    .returning({ id: verification.id });
  return Boolean(claimed);
}

/** Shared identity behavior, constructed by the selected application's server entry. */
export function createApplicationAuth(
  { policy, provider, requireEmailVerification = false }: ApplicationIdentity,
  {
    database: db,
    baseURL,
    secret,
    socialProviders,
    mcpRedirectAllowlist,
    email,
    canInviteMembers,
    events,
  }: IdentityDependencies,
) {
  const assertCanInviteMembers = async (organizationId: string) => {
    if (!(await canInviteMembers(organizationId)))
      throw new APIError("FORBIDDEN", {
        message: "Invitations are unavailable for this organization.",
      });
  };
  const { authPlugins, identityAdapter, organizationHooks, createSessionOnboardingHook } = provider;
  const creationHooks = organizationHooks();
  const mcpResource = mcpResourceForBaseURL(baseURL);
  // The plugin seeds `resources` into the database on startup, and prerendering
  // has none. The running server seeds on start or on first resource lookup.
  const mcpResources = process.env.TSS_PRERENDERING === "true" ? [] : [mcpResource];

  // In dev, the app may be reached on either form of the loopback host.
  // The MCP org picker and consent use auth.api server-side (see data/mcp/oauth.ts).
  const trustedOrigins = [
    ...new Set([
      baseURL,
      baseURL.replace("localhost", "127.0.0.1"),
      baseURL.replace("127.0.0.1", "localhost"),
    ]),
  ];
  const google = socialProviders?.google;
  const configuredSocialProviders =
    requireEmailVerification && google
      ? {
          ...socialProviders,
          google: async () => ({
            ...(typeof google === "function" ? await google() : google),
            requireEmailVerification: true,
          }),
        }
      : socialProviders;

  const commitTasks = requireEmailVerification
    ? new AsyncLocalStorage<Array<() => Promise<void>>>()
    : undefined;
  async function findUserVerification(userId: string) {
    const [user] = await db
      .select({ emailVerified: userTable.emailVerified })
      .from(userTable)
      .where(eq(userTable.id, userId));
    return user;
  }
  const isDeviceUserEmailVerified = requireEmailVerification
    ? async (userId: string) => (await findUserVerification(userId))?.emailVerified ?? false
    : undefined;
  const auth = betterAuth({
    baseURL,
    secret,
    trustedOrigins,
    database: identityLifecycleAdapter(db, identityAdapter, events, provider, commitTasks),
    socialProviders: configuredSocialProviders,
    user: {
      deleteUser: {
        enabled: true,
        beforeDelete: async (user): Promise<void> => accounts.beforeDeleteUser(user.id),
      },
    },
    onAPIError: {
      errorURL: "/auth/error",
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: email.enabled
        ? async ({ user, url }) => {
            email.sendPasswordReset({ to: user.email, url });
          }
        : undefined,
    },
    emailVerification: {
      expiresIn: requireEmailVerification ? 15 * 60 : undefined,
      sendVerificationEmail: async ({ user, url }, request) => {
        const path = request && new URL(request.url).pathname;
        const isEmailChange =
          path === "/api/auth/change-email" || path === "/api/auth/verify-email";
        if (!requireEmailVerification || isEmailChange) {
          email.sendVerification({ to: user.email, url });
          return;
        }
        const send = async () => {
          if (await claimVerificationEmail(db, secret, user.email)) {
            email.sendVerification({
              to: user.email,
              url: emailVerificationUrl(url, trustedOrigins),
            });
          }
        };
        // Password signup invokes the mail callback while holding its identity
        // transaction. Claim the delivery after commit to free that connection.
        const tasks = commitTasks?.getStore();
        if (!tasks) {
          await send();
          return;
        }
        tasks.push(async () => {
          try {
            await send();
          } catch (error) {
            // Signup has committed. The user can retry from the verification page.
            serverLogger.error(
              "email_verification.deferred_send.failed",
              exceptionAttributes(error),
            );
          }
        });
      },
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
    },
    account: {
      // Cloud requires local verification before an OAuth account can link
      // implicitly. Self-hosted installations can run without SMTP.
      accountLinking: {
        requireLocalEmailVerified: requireEmailVerification,
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            const callbackURL = context?.body?.callbackURL;
            await enforceIdentityPolicy(() =>
              policy.beforeUserCreate(
                user,
                invitationIdFromRedirect(typeof callbackURL === "string" ? callbackURL : undefined),
              ),
            );
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            let activeOrganizationId = await getMarkedDeviceOrganizationId(db, session);

            // Prefer the org the user most recently had active (their "current"
            // org) so a fresh login reuses it instead of picking the first one.
            if (!activeOrganizationId) {
              activeOrganizationId = await getLastUsedOrganizationId(db, session);
            }

            // A single membership is unambiguous. If there are several and no
            // previous selection, leave the session without an active org so the
            // user can choose rather than depending on database row order.
            if (!activeOrganizationId) {
              const existingMemberships = await db
                .select({
                  organizationId: member.organizationId,
                })
                .from(member)
                .where(eq(member.userId, session.userId))
                .limit(2);

              activeOrganizationId = selectSoleOrganization(
                existingMemberships.map((membership) => membership.organizationId),
              );
            }

            return {
              data: {
                ...session,
                activeOrganizationId,
              },
            };
          },
          after: createSessionOnboardingHook(async (body): Promise<{ id: string } | null> =>
            createOrganization({ body }),
          ),
        },
      },
    },
    hooks: createIdentityAuthHooks(
      async (headers): Promise<{ response: ResolvedSession | null; headers: Headers }> =>
        auth.api.getSession({ headers, returnHeaders: true }),
    ),
    plugins: [
      invitationVisibilityPlugin(),
      cliDeviceOrganizationPlugin({
        isEmailVerified: isDeviceUserEmailVerified,
        onError: (stage, error) => {
          serverLogger.error(`cli_device_organization.${stage}.failed`, exceptionAttributes(error));
        },
      }),
      organizationPlugin({
        ac: orgAc,
        roles: orgRoles,
        // Organization creation is controlled by server-owned flows.
        allowUserToCreateOrganization: false,
        creatorRole: "owner",
        // Without SMTP, the invitation link authorizes signup for its recipient.
        // With SMTP, Better Auth also requires proof of email ownership.
        requireEmailVerificationOnInvitation: email.enabled,
        cancelPendingInvitationsOnReInvite: true,
        sendInvitationEmail: async (data, request) => {
          if (request?.headers.get(INVITATION_EMAIL_HEADER) === "false") return;
          email.sendInvitation({
            to: data.email,
            inviterName: data.inviter.user.name,
            organizationName: data.organization.name,
            role: data.role,
            inviteUrl: invitationUrl(data.id, baseURL),
          });
        },
        organizationHooks: {
          ...creationHooks,
          beforeCreateOrganization: async (input) => {
            await provider.lockUserLifecycle(input.user.id);
            // Read the owner again under the lock to see their current status.
            const user = await findUserVerification(input.user.id);
            if (!user)
              throw new APIError("UNAUTHORIZED", {
                message: "Unauthenticated",
              });
            if (requireEmailVerification && !user.emailVerified)
              throw new APIError("FORBIDDEN", {
                code: "EMAIL_NOT_VERIFIED",
                message: "Verify your email address before creating an organization.",
              });
            return creationHooks.beforeCreateOrganization?.(input);
          },
          ...membershipOrganizationHooks(policy),
          beforeAddMember: async ({ member: newMember }) => {
            const existingMembers = await db
              .select({ id: member.id })
              .from(member)
              .where(eq(member.organizationId, newMember.organizationId))
              .limit(1);
            if (existingMembers.length === 0) return;

            await assertCanInviteMembers(newMember.organizationId);
            await enforceIdentityPolicy(() =>
              policy.beforeMembershipChange(
                newMember.organizationId,
                newMember.userId,
                newMember.role,
              ),
            );
          },
          beforeCreateInvitation: async ({ invitation: newInvitation }) => {
            await assertCanInviteMembers(newInvitation.organizationId);
          },
          beforeAcceptInvitation: async ({ invitation: acceptedInvitation, user }) => {
            await assertCanInviteMembers(acceptedInvitation.organizationId);
            await enforceIdentityPolicy(() =>
              policy.beforeMembershipChange(
                acceptedInvitation.organizationId,
                user.id,
                acceptedInvitation.role,
              ),
            );
          },
          beforeDeleteOrganization: async ({ organization }) => {
            await enforceIdentityPolicy(() => policy.assertDeletable(organization.id));
          },
        },
      }),
      cliDeviceAuthorization(isDeviceUserEmailVerified),
      apiKey(API_KEY_CONFIGS),
      apiKeyServerOnlyWritesPlugin(),
      bearer(),
      membershipMutationPlugin(
        policy,
        async (headers): Promise<{ user: { id: string } } | null> =>
          auth.api.getSession({ headers }),
        provider.beforeMembershipMutation,
      ),
      ...(authPlugins?.(async (input): Promise<{ id: string } | null> =>
        createOrganization(input),
      ) ?? []),
      jwt({ disableSettingJwtHeader: true, disabledPaths: ["/token"] }),
      mcpBlockedClientPlugin(mcpRedirectAllowlist),
      oauthProvider({
        loginPage: "/auth/sign-in",
        consentPage: "/mcp/consent",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Anyone can register any callback, so only loopback and allowlisted
        // callbacks may receive a code.
        validateRedirectUri: (uri, _registered, defaultResult) =>
          defaultResult && isAllowedRedirectUri(uri, mcpRedirectAllowlist),
        // MCP native clients omit application_type when registering loopback callbacks.
        clientRegistrationDefaultApplicationType: "infer",
        // The MCP resource is installation-wide, as it was with validAudiences.
        // Resource administration is not exposed by Everr.
        resourcePrivileges: () => false,
        resources: mcpResources,
        enforcePerClientResources: false,
        clientRegistrationAllowedResources: mcpResources,
        scopes: ["openid", "profile", "email", "offline_access", "observability:read"],
        postLogin: {
          // A legacy Cloud session visits the consent screen to verify its
          // email, even when this client already has consent.
          page: "/mcp/consent",
          shouldRedirect: async ({ user }) => requireEmailVerification && !user.emailVerified,
          consentReferenceId: async ({ user, session, scopes }) => {
            if (requireEmailVerification && !user.emailVerified)
              throw new APIError("FORBIDDEN", {
                error: "access_denied",
                error_description: "Verify your email address before authorizing this client.",
              });
            const orgId = selectedOrgId(session.activeOrganizationId);
            if (scopes.includes("observability:read") && !orgId) {
              throw new APIError("BAD_REQUEST", {
                message:
                  "No active organization to authorize. Create one in Everr, then reconnect.",
              });
            }
            return orgId;
          },
        },
        // The provider reloads the grant's user before this hook, including
        // for codes issued before rollout and refreshes without a browser session.
        customTokenResponseFields: requireEmailVerification
          ? async ({ user, grantType }) => {
              if (grantType !== "client_credentials" && !user?.emailVerified)
                throw new APIError("BAD_REQUEST", {
                  error: "invalid_grant",
                  error_description: "Verify your email address before requesting new tokens.",
                });
              return {};
            }
          : undefined,
        customAccessTokenClaims: async ({ referenceId }) => ({
          org_id: referenceId,
        }),
      }),
      tanstackStartCookies(), // must be last
    ],
    logger: {
      level: "debug",
    },
  });

  // Preserve Better Auth's response options and endpoint metadata while giving
  // server calls the same lock lifetime as HTTP requests and account deletion.
  const createOrganization: typeof auth.api.createOrganization = Object.assign(
    (input: Parameters<typeof auth.api.createOrganization>[0]) =>
      provider.withIdentityRequest(() => auth.api.createOrganization(input)),
    auth.api.createOrganization,
  );

  const accounts = createAccountLifecycle({
    database: db,
    api: auth.api,
    policy,
    withIdentityRequest: provider.withIdentityRequest,
    lockUserLifecycle: provider.lockUserLifecycle,
    lockAccountDeletion: provider.lockAccountDeletion,
    sessionFreshAge: async () => (await auth.$context).sessionConfig.freshAge,
  });
  return {
    ...auth,
    api: { ...auth.api, createOrganization },
    deleteAccount: accounts.deleteAccount,
    handler: (request: Request) =>
      provider.withIdentityRequest(() => runWithDeviceOrgCapture(() => auth.handler(request))),
  };
}
