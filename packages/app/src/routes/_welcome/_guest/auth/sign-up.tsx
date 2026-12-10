import { Button } from "@everr/ui/components/button";
import { Input } from "@everr/ui/components/input";
import { Label } from "@everr/ui/components/label";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { getOrganizationCreationVerification } from "#app/common/email-verification.ts";
import { returnToSchema } from "#app/common/return-to.ts";
import { canOpenSignup } from "#app/data/signup.ts";
import { authClient } from "#app/lib/auth-client.ts";
import { startEmailVerificationCooldown } from "#app/lib/email-verification-cooldown.ts";
import {
  AuthPageError,
  AuthPageHeader,
  AuthProviderSeparator,
  buildAuthErrorCallbackURL,
  buildPostAuthenticationURL,
  GoogleAuthButton,
} from "../-components/auth-page";

const SignUpSearchSchema = z.object({
  redirect: returnToSchema.optional(),
  email: z.string().optional(),
  error: z.string().optional(),
});

export const Route = createFileRoute("/_welcome/_guest/auth/sign-up")({
  validateSearch: SignUpSearchSchema,
  beforeLoad: async ({ context, search }) => {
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
    if (!(await canOpenSignup({ data: { redirect: search.redirect } }))) {
      throw redirect({ to: "/auth/sign-in", search, replace: true });
    }
  },
  component: SignUp,
});

function SignUp() {
  const { googleSignInEnabled, requireEmailVerification } = Route.useRouteContext();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { redirect: redirectTo, email: prefillEmail, error: googleError } = Route.useSearch();
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const callbackURL = buildPostAuthenticationURL(redirectTo);
  const errorCallbackURL = buildAuthErrorCallbackURL("/auth/sign-up", {
    redirect: redirectTo,
    email: prefillEmail,
  });

  const form = useForm({
    defaultValues: {
      name: "",
      email: prefillEmail ?? "",
      password: "",
    },
    onSubmit: async ({ value }) => {
      setError(null);
      setIsSubmitting(true);

      try {
        const result = await authClient.signUp.email({
          name: value.name,
          email: value.email,
          password: value.password,
          callbackURL,
        });

        if (result.error) {
          setError(result.error.message ?? "Sign up failed. Please try again.");
          return;
        }

        if (requireEmailVerification && result.data?.token === null) {
          startEmailVerificationCooldown(value.email);
          await navigate({
            to: "/auth/verify-email",
            search: { redirect: redirectTo, ...getOrganizationCreationVerification(redirectTo) },
            state: (state) => ({ ...state, verificationEmail: value.email }),
            replace: true,
          });
          return;
        }

        // Nothing read while signed out, or by a previous session, carries over.
        queryClient.clear();
        await navigate({
          href: redirectTo ?? "/",
          replace: true,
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
      <AuthPageHeader title="Create your account" subtitle="Get started with Everr" />

      {googleSignInEnabled && (
        <div className="flex flex-col gap-4">
          <GoogleAuthButton
            label="Sign up with Google"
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
        <form.Field name="name">
          {(field) => (
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                type="text"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                placeholder="Your name"
                required
                autoComplete="name"
              />
            </div>
          )}
        </form.Field>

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
                placeholder="Choose a password"
                required
                autoComplete="new-password"
              />
            </div>
          )}
        </form.Field>

        <AuthPageError
          error={error}
          googleError={requireEmailVerification ? googleError : undefined}
        />

        <Button type="submit" className="w-full" disabled={isSubmitting} loading={isSubmitting}>
          Sign up
        </Button>
      </form>

      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link
          to="/auth/sign-in"
          search={{ redirect: redirectTo, email: prefillEmail }}
          className="font-medium text-foreground hover:underline"
        >
          Sign in
        </Link>
      </p>
    </>
  );
}
