import { pages } from "@composition/pages";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/settings/account/profile")({
  staticData: { breadcrumb: "Profile" },
  head: () => ({ meta: [{ title: "Everr - Profile" }] }),
  component: ProfilePage,
});

function ProfilePage() {
  return <pages.account />;
}
