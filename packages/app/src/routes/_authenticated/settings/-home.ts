import { redirect } from "@tanstack/react-router";
import type { ApplicationPath } from "#app/composition/client.ts";

/** Sends `/settings` and `/settings/organization` to the first page the user can open. */
export function redirectToSettingsHome({
  context: { organizationSettingsHome },
}: {
  context: { organizationSettingsHome?: ApplicationPath };
}): never {
  throw redirect({
    to: organizationSettingsHome ?? "/settings/account/profile",
    replace: true,
  });
}
