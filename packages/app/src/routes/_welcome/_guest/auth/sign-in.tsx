import { productUI } from "@composition/ui";
import { Button } from "@everr/ui/components/button";
import { Input } from "@everr/ui/components/input";
import { Label } from "@everr/ui/components/label";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { getOrganizationCreationVerification } from "#app/common/email-verification.ts";
import { getMcpVerificationRedirect, mcpConsentPath } from "#app/common/mcp-consent.ts";
import { returnToSchema } from "#app/common/return-to.ts";
import { authClient } from "#app/lib/auth-client.ts";
import {
  AuthPageError,
  AuthPageHeader,
  AuthProviderSeparator,
  buildAuthErrorCallbackURL,
  GoogleAuthButton,
} from "../-components/auth-page";

const SignInSearchSchema = z.object({
  redirect: returnToSchema.optional(),
  email: z.string().optional(),
  error: z.string().optional(),
});

export const Route = createFileRoute("/_welcome/_guest/auth/sign-in")({
  validateSearch: SignInSearchSchema,
  beforeLoad: ({ context, search }) => {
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
  },
  component: SignIn,
});

function SignIn() {
  const { googleSignInEnabled, requireEmailVerification } = Route.useRouteContext();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { redirect: redirectTo, email: prefillEmail, error: googleError } = Route.useSearch();
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const verificationRedirect =
    redirectTo ??
    (requireEmailVerification
      ? getMcpVerificationRedirect(router.history.location.search)
      : undefined);
  const callbackURL = verificationRedirect ?? "/";
  const organizationCreationVerification = requireEmailVerification
    ? getOrganizationCreationVerification(redirectTo)
    : undefined;
  const errorCallbackURL = buildAuthErrorCallbackURL("/auth/sign-in", {
    redirect: verificationRedirect,
    email: prefillEmail,
  });

  const form = useForm({
    defaultValues: {
      email: prefillEmail ?? "",
      password: "",
    },
    onSubmit: async ({ value }) => {
      setError(null);
      setIsSubmitting(true);

      try {
        const result = await authClient.signIn.email({
          email: value.email,
          password: value.password,
          ...(organizationCreationVerification && { callbackURL }),
        });

        if (result.error) {
          if (requireEmailVerification && result.error.code === "EMAIL_NOT_VERIFIED") {
            await navigate({
              to: "/auth/verify-email",
              search: { redirect: verificationRedirect, ...organizationCreationVerification },
              state: (state) => ({ ...state, verificationEmail: value.email }),
              replace: true,
            });
            return;
          }
          setError(result.error.message ?? "Sign in failed. Please try again.");
          return;
        }

        // Nothing read while signed out, or by a previous session, carries over.
        queryClient.clear();
        // Better Auth already follows the OAuth provider's redirect after sign-in.
        if (result.data?.redirect && result.data.url) return;
        await navigate({
          href: redirectTo ?? "/",
          reloadDocument: requireEmailVerification && redirectTo?.startsWith(`${mcpConsentPath}?`),
        });
      } catch {
        setError("An unexpected error occurred. Please try again.");
      } finally {
        setIsSubmitting(false);
      }
    },
  });

  return (
    <>
      <AuthPageHeader title="Sign in to Everr" subtitle="Enter your credentials to continue" />

      {googleSignInEnabled && (
        <div className="flex flex-col gap-4">
          <GoogleAuthButton
            label="Sign in with Google"
            callbackURL={callbackURL}
            errorCallbackURL={errorCallbackURL}
            disabled={isSubmitting}
            onError={setError}
          />
          <AuthProviderSeparator />
        </div>
      )}

      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void form.handleSubmit();
        }}
      >
        <form.Field name="email">
          {(field) => (
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                placeholder="you@example.com"
                required
                autoComplete="username"
              />
            </div>
          )}
        </form.Field>

        <form.Field name="password">
          {(field) => (
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                placeholder="Your password"
                required
                autoComplete="current-password"
              />
            </div>
          )}
        </form.Field>

        <div className="flex justify-end">
          <Link
            to="/auth/forgot-password"
            className="text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            Forgot password?
          </Link>
        </div>

        <AuthPageError
          error={error}
          googleError={requireEmailVerification ? googleError : undefined}
        />

        <Button type="submit" className="w-full" disabled={isSubmitting} loading={isSubmitting}>
          Sign in
        </Button>
      </form>

      <productUI.SignInFooter redirect={verificationRedirect} email={prefillEmail} />
    </>
  );
}
