import { notFound } from "@tanstack/react-router";
import { eq } from "drizzle-orm";
import { db } from "#app/db/client.ts";
import { githubInstallationOrganizations } from "#app/db/schema/index.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import { getGithubConfiguration } from "../integrations/github/configuration";

async function getInstallationsForOrganization(organizationId: string) {
  if (!getGithubConfiguration()) throw notFound();
  return db
    .select({
      installationId: githubInstallationOrganizations.githubInstallationId,
      status: githubInstallationOrganizations.status,
      createdAt: githubInstallationOrganizations.createdAt,
      updatedAt: githubInstallationOrganizations.updatedAt,
    })
    .from(githubInstallationOrganizations)
    .where(eq(githubInstallationOrganizations.organizationId, organizationId));
}

export const getGithubAppInstallStatus = createAuthenticatedServerFn({
  method: "GET",
}).handler(async ({ context: { session } }) => {
  const installations = await getInstallationsForOrganization(session.session.activeOrganizationId);

  return installations.map((installation) => ({
    installed: installation.status === "active",
    installationId: installation.installationId,
    installedAt: installation.createdAt,
    status: installation.status,
  }));
});
