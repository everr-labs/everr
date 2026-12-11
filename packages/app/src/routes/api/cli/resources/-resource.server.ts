import type { CliOrganizationContext } from "#app/lib/cli-organization.server.ts";
import {
  deleteResource,
  getResource,
  isResourceKind,
} from "#app/data/as-code/resource-admin.server.ts";
import { getBuiltinDashboard } from "#app/data/dashboards/built-in/catalog/index.ts";
import { BUILTIN_PROJECT } from "#app/data/dashboards/schema.ts";
import { notFoundResponse, reservedProjectResponse, unknownKindResponse } from "./-responses";

type ResourceRequest = {
  params: { kind: string; project: string; slug: string };
  context: Pick<CliOrganizationContext, "organization">;
};

export const resourceHandlers = {
  GET: async ({ params, context }: ResourceRequest) => {
    const { kind, project, slug } = params;
    if (!isResourceKind(kind)) return unknownKindResponse(kind);
    // Only dashboards exist under the `built-in` pseudo-project, and
    // only for reading: built-ins are catalog entries, not rows, so
    // there is nothing a write verb could touch (ADR 0004).
    if (project === BUILTIN_PROJECT) {
      const builtin = kind === "dashboard" ? getBuiltinDashboard(slug) : undefined;
      return builtin ? Response.json(builtin.document) : notFoundResponse(kind, project, slug);
    }
    const document = await getResource(context.organization.id, kind, project, slug);
    if (document === null) return notFoundResponse(kind, project, slug);
    return Response.json(document);
  },
  DELETE: async ({ params, context }: ResourceRequest) => {
    const { kind, project, slug } = params;
    if (!isResourceKind(kind)) return unknownKindResponse(kind);
    let deleted: boolean;
    try {
      deleted = await deleteResource(context.organization.id, kind, project, slug);
    } catch (error) {
      const forbidden = reservedProjectResponse(error);
      if (forbidden) return forbidden;
      throw error;
    }
    if (!deleted) return notFoundResponse(kind, project, slug);
    return Response.json({ ok: true, kind, project, slug });
  },
};
