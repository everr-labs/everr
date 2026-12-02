import { createFileRoute } from "@tanstack/react-router";
import { redirectToSettingsHome } from "../-home";

export const Route = createFileRoute("/_authenticated/settings/organization/")({
  staticData: { allowDuringOrganizationSetup: true },
  beforeLoad: redirectToSettingsHome,
});
