import { storage } from "@composition/storage";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { z } from "zod";
import { auth } from "#app/identity/server.ts";
import { createOrganizationAdminServerFn } from "#app/lib/serverFn.ts";

export const renameOrganization = createOrganizationAdminServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(1).max(100) }))
  .handler(async ({ data, context: { organization } }) => {
    storage.assertStorageReady(organization.metadata);

    const updated = await auth.api.updateOrganization({
      headers: getRequestHeaders(),
      body: { organizationId: organization.id, data: { name: data.name } },
    });
    if (!updated) throw new Error("Could not rename the organization.");
    return { name: updated.name };
  });
