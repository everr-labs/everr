import { navigation } from "@composition/navigation";
import { createFileRoute } from "@tanstack/react-router";
import { requireAppAccess } from "#app/lib/require-app-access.ts";

export const Route = createFileRoute("/_authenticated/_organization/settings/_appAccess")({
  beforeLoad: async (options) => {
    await requireAppAccess(options);
    navigation.ensureStorageReady(options.context.organization.metadata, options.location.href);
  },
});
