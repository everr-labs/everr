import type { CliOrganizationContext } from "#app/lib/cli-organization.server.ts";
import { isResourceKind, listResources } from "#app/data/as-code/resource-admin.server.ts";
import { unknownKindResponse } from "./-responses";

export const resourcesHandlers = {
  GET: async ({
    request,
    context,
  }: {
    request: Request;
    context: Pick<CliOrganizationContext, "organization">;
  }) => {
    const url = new URL(request.url);
    const kindParam = url.searchParams.get("kind") ?? undefined;
    if (kindParam !== undefined && !isResourceKind(kindParam)) {
      return unknownKindResponse(kindParam);
    }
    const repoid = url.searchParams.get("repoid") ?? undefined;
    const resources = await listResources(context.organization.id, {
      kind: kindParam,
      repoid,
    });
    return Response.json(resources);
  },
};
