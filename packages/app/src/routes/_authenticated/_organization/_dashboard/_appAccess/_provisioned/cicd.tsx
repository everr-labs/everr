import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd",
)({
  staticData: { breadcrumb: "CI/CD" },
  head: () => ({
    meta: [{ title: "Everr - CI/CD" }],
  }),
});
