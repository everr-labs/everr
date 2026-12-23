import { pages } from "@composition/pages";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/settings/organization/_appAccess/general")({
  staticData: { breadcrumb: "General" },
  head: () => ({ meta: [{ title: "Everr - General settings" }] }),
  component: GeneralPage,
});

function GeneralPage() {
  return <pages.organizationGeneral />;
}
