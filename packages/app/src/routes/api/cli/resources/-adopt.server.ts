import type { CliOrganizationContext } from "#app/lib/cli-organization.server.ts";
import { z } from "zod";
import { adoptResource, isResourceKind } from "#app/data/as-code/resource-admin.server.ts";
import { notFoundResponse, reservedProjectResponse, unknownKindResponse } from "./-responses";

const BodySchema = z.object({ repoid: z.string().min(1) });

type ResourceRequest = {
  params: { kind: string; project: string; slug: string };
  context: Pick<CliOrganizationContext, "organization">;
};

export const adoptHandlers = {
  POST: async ({ request, params, context }: ResourceRequest & { request: Request }) => {
    const { kind, project, slug } = params;
    if (!isResourceKind(kind)) return unknownKindResponse(kind);
    const parsed = BodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return Response.json(
        { error: "body must be { repoid: <non-empty string> }" },
        { status: 400 },
      );
    }
    let result: Awaited<ReturnType<typeof adoptResource>>;
    try {
      result = await adoptResource(
        context.organization.id,
        kind,
        project,
        slug,
        parsed.data.repoid,
      );
    } catch (error) {
      const forbidden = reservedProjectResponse(error);
      if (forbidden) return forbidden;
      throw error;
    }
    if (!result.found) return notFoundResponse(kind, project, slug);
    return Response.json({
      kind,
      project,
      slug,
      repoid: parsed.data.repoid,
      alreadyOwned: result.alreadyOwned,
    });
  },
};
