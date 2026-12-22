import { productUI } from "@composition/ui";
import { ShellSearchSchema, shellRouteOptions } from "@everr/telemetry-explorer/shell";
import { buttonVariants } from "@everr/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@everr/ui/components/empty";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { DashboardLayout } from "#app/components/dashboard-layout.tsx";

const DashboardSearchSchema = ShellSearchSchema.extend({
  // Active preview (a preview/branch name). App-wide context: retained across
  // navigation (below) so the whole app stays in the same preview until the
  // user switches back to Live. Absent = Live. Bounded here (matching the
  // server's previewNameSchema cap) and coerced to Live on anything oversized,
  // so retainSearchParams can't carry a junk value around; control-character
  // rejection stays authoritative on the server at apply time.
  preview: z.string().max(200).optional().catch(undefined),
  // CLI links pin the preview to the organization that accepted the apply.
  previewOrg: z.string().min(1).optional(),
  // Dashboard variable values, e.g. ?vars={"env":"prod","svc":["a","b"]}.
  // Deliberately NOT retained across navigation — different dashboards have
  // different variables. Malformed values fall back to spec defaults.
  vars: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .optional()
    .catch(undefined),
});

// Named before it is spread: router/create-route-property-order throws on a
// spread that is not an identifier (https://github.com/TanStack/router/issues/8673).
const shell = shellRouteOptions({ retain: ["preview", "previewOrg"] });

class PreviewOrganizationMismatch extends Error {
  constructor(readonly organizationId: string) {
    super("This preview belongs to another organization");
  }
}

export const Route = createFileRoute("/_authenticated/_organization/_dashboard")({
  ...shell,
  validateSearch: DashboardSearchSchema,
  beforeLoad: ({ context, search }) => {
    // Preview names are only unique within an organization. Block child
    // loaders before they can resolve the same name in the active one.
    if (search.preview && search.previewOrg && search.previewOrg !== context.organization.id) {
      throw new PreviewOrganizationMismatch(search.previewOrg);
    }
    shell.beforeLoad({ search });
  },
  component: DashboardLayout,
  errorComponent: ({ error }) => {
    if (!(error instanceof PreviewOrganizationMismatch)) throw error;
    return (
      <Empty className="min-h-dvh">
        <EmptyHeader>
          <EmptyTitle as="h2">{error.message}</EmptyTitle>
          <EmptyDescription>
            Open this link while signed in to organization{" "}
            <code className="break-all">{error.organizationId}</code>.
          </EmptyDescription>
        </EmptyHeader>
        {productUI.PreviewOrganizationSwitch && (
          <productUI.PreviewOrganizationSwitch organizationId={error.organizationId} />
        )}
        <Link
          to="/"
          search={{ preview: undefined, previewOrg: undefined }}
          className={buttonVariants({ variant: "outline" })}
        >
          Back to app
        </Link>
      </Empty>
    );
  },
});
