import { createFileRoute, redirect } from "@tanstack/react-router";

// Account settings moved under Settings; old links and bookmarks still land.
export const Route = createFileRoute("/_authenticated/account")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/account/profile", replace: true });
  },
});
