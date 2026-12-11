import { deployment } from "@composition/deployment";

import type { CliOrganizationContext } from "#app/lib/cli-organization.server.ts";

export const meHandlers = {
  GET: ({ context }: { context: CliOrganizationContext }) => {
    const { user, organization } = context;
    return Response.json({
      userId: user.id,
      organizationId: organization.id,
      email: user.email,
      name: user.name || user.email,
      organizationName: organization.name,
      ingestEndpoint: deployment.ingestEndpoint ?? null,
    });
  },
};
