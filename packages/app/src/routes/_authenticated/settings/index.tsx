import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/settings/")({
  beforeLoad: ({ context: { organizationSettingsHome } }) => {
    throw redirect({
      to: organizationSettingsHome ?? "/settings/account/profile",
      replace: true,
    });
  },
});
