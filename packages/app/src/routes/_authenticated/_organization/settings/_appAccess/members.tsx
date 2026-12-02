import { pages } from "@composition/pages";
import { createFileRoute } from "@tanstack/react-router";

const members = pages.members;

export const Route = createFileRoute("/_authenticated/_organization/settings/_appAccess/members")({
  staticData: { breadcrumb: "Members" },
  loader: ({ context }) =>
    members.load?.({
      queryClient: context.queryClient,
      organizationId: context.organization.id,
    }),
  head: () => ({ meta: [{ title: "Everr - Members" }] }),
  component: MembersPage,
});

function MembersPage() {
  const { organization } = Route.useRouteContext();
  return <members.component organizationId={organization.id} />;
}
