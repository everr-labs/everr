import { createFileRoute } from "@tanstack/react-router";
import { requireAppAccess } from "#app/lib/require-app-access.ts";

export const Route = createFileRoute("/_authenticated/_organization/_dashboard/_appAccess")({
  beforeLoad: requireAppAccess,
});
