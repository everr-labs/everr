import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { isPasswordRecoveryPage } from "#app/lib/email-verification-access.ts";

export const Route = createFileRoute("/_welcome/_guest")({
  beforeLoad: ({ context: { session, requireEmailVerification }, location }) => {
    if (
      requireEmailVerification &&
      session &&
      !session.user.emailVerified &&
      isPasswordRecoveryPage(location.pathname)
    )
      return;
    if (session?.user) {
      throw redirect({ to: "/" });
    }
  },
  component: GuestLayout,
});

function GuestLayout() {
  return (
    <main className="flex flex-1 items-center justify-center px-6 py-6 lg:min-h-dvh lg:py-16">
      <div className="w-full max-w-sm space-y-6 lg:space-y-8">
        <Outlet />
      </div>
    </main>
  );
}
