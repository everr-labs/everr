import { createFileRoute, redirect } from "@tanstack/react-router";
import { emailVerificationPath } from "#app/common/email-verification.ts";
import { returnToSchema } from "#app/common/return-to.ts";
import { requireSession } from "#app/lib/route-access.ts";

export const Route = createFileRoute("/_authenticated")({
  // Keep guard inference independent of `matches`, which depends on the full router.
  beforeLoad: (options): ReturnType<typeof requireSession> => {
    const context = requireSession(options);
    if (
      options.location.pathname === "/device" &&
      options.context.requireEmailVerification &&
      !context.session.user.emailVerified
    ) {
      throw redirect({
        to: emailVerificationPath,
        search: { redirect: returnToSchema.parse(options.location.href) },
        replace: true,
      });
    }
    return context;
  },
});
