import { and, eq } from "drizzle-orm";
import { db } from "#app/db/client.ts";
import { githubInstallationOrganizations, member } from "#app/db/schema/index.ts";
import { AuthError } from "#app/lib/auth-failure.ts";
import { parseInstallState } from "#app/lib/github-install-state.ts";
import { isOrganizationAdmin } from "#app/lib/organization-role.ts";
import { getSession } from "#app/lib/session.server.ts";
import { getGithubConfiguration } from "./configuration";

// A relative Location: the request URL's origin depends on whether the server
// trusts the proxy's forwarded headers, and the browser resolves this against the
// page it actually loaded
function redirectToGithub(status: string, reason?: string): Response {
  const search = new URLSearchParams({ github_install: status });
  if (reason) {
    search.set("reason", reason);
  }
  return new Response(null, {
    status: 302,
    headers: { Location: `/settings/organization/integrations?${search}` },
  });
}

export async function handleInstallCallback(request: Request): Promise<Response> {
  const configuration = getGithubConfiguration();
  if (!configuration) return new Response("Not found", { status: 404 });
  const callbackURL = new URL(request.url);
  const installationIdParam = callbackURL.searchParams.get("installation_id");
  const state = callbackURL.searchParams.get("state");
  if (!installationIdParam || !state) {
    return redirectToGithub("error", "missing_params");
  }

  const installationId = Number(installationIdParam);
  if (!Number.isSafeInteger(installationId) || installationId <= 0) {
    return redirectToGithub("error", "invalid_installation_id");
  }

  let session;
  try {
    session = await getSession({ headers: request.headers });
  } catch (error) {
    if (error instanceof AuthError) return redirectToGithub("error", "email_not_verified");
    throw error;
  }
  if (!session?.user) {
    return redirectToGithub("error", "unauthenticated");
  }

  let parsedState: { organizationId: string; userId: string };
  try {
    parsedState = parseInstallState(state);
  } catch {
    return redirectToGithub("error", "invalid_state");
  }

  if (parsedState.userId !== session.user.id) {
    return redirectToGithub("error", "state_user_mismatch");
  }

  const [currentMembership] = await db
    .select({ id: member.id, role: member.role })
    .from(member)
    .where(
      and(
        eq(member.userId, session.user.id),
        eq(member.organizationId, parsedState.organizationId),
      ),
    )
    .limit(1);
  if (!currentMembership) {
    return redirectToGithub("error", "membership_missing");
  }
  if (!isOrganizationAdmin(currentMembership.role)) {
    return redirectToGithub("error", "not_authorized");
  }

  try {
    const [existing] = await db
      .select({
        githubInstallationId: githubInstallationOrganizations.githubInstallationId,
        organizationId: githubInstallationOrganizations.organizationId,
      })
      .from(githubInstallationOrganizations)
      .where(eq(githubInstallationOrganizations.githubInstallationId, installationId))
      .limit(1);

    if (existing) {
      if (existing.organizationId !== parsedState.organizationId) {
        return redirectToGithub("error", "already_linked");
      }

      await db
        .update(githubInstallationOrganizations)
        .set({
          status: "active",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(githubInstallationOrganizations.githubInstallationId, installationId),
            eq(githubInstallationOrganizations.organizationId, parsedState.organizationId),
          ),
        );
    } else {
      await db.insert(githubInstallationOrganizations).values({
        githubInstallationId: installationId,
        organizationId: parsedState.organizationId,
        status: "active",
      });
    }
  } catch {
    return redirectToGithub("error", "link_failed");
  }

  // The installation runs in a popup. The originating GitHub page polls
  // the organization status and updates when this window closes.
  return new Response(
    `<!DOCTYPE html>
<html><head><title>GitHub App Installed</title></head>
<body><p>Installation successful. You may close this tab.</p>
<script>window.close()</script></body></html>`,
    { status: 200, headers: { "Content-Type": "text/html" } },
  );
}
