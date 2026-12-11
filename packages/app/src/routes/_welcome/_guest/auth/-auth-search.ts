import { redirect } from "@tanstack/react-router";
import { z } from "zod";
import { getOrganizationCreationVerification } from "#app/common/email-verification.ts";
import { returnToSchema } from "#app/common/return-to.ts";

export const authSearchSchema = z.object({
  redirect: returnToSchema.optional(),
  email: z.string().optional(),
  error: z.string().optional(),
});

export function redirectUnverifiedGoogleUser({
  context,
  search,
}: {
  context: { requireEmailVerification: boolean };
  search: z.infer<typeof authSearchSchema>;
}) {
  if (context.requireEmailVerification && search.error === "email_not_verified") {
    throw redirect({
      to: "/auth/verify-email",
      search: {
        redirect: search.redirect,
        source: "google",
        ...getOrganizationCreationVerification(search.redirect),
      },
      replace: true,
    });
  }
}
