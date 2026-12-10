import { Button } from "@everr/ui/components/button";
import { Input } from "@everr/ui/components/input";
import { Label } from "@everr/ui/components/label";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import {
  buildEmailVerificationPath,
  emailVerificationPath,
} from "#app/common/email-verification.ts";
import { mcpConsentPath } from "#app/common/mcp-consent.ts";
import { returnToSchema } from "#app/common/return-to.ts";
import { authClient } from "#app/lib/auth-client.ts";
import {
  getEmailVerificationCooldown,
  startEmailVerificationCooldown,
  useEmailVerificationCooldown,
  verificationEmailButtonLabel,
} from "#app/lib/email-verification-cooldown.ts";
import { AuthPageHeader } from "../_guest/-components/auth-page";

const verificationSearch = z.object({
  redirect: returnToSchema.optional().transform((destination) => {
    if (!destination) return;
    const path = new URL(destination, "https://everr.invalid").pathname.toLowerCase();
    return path.replace(/\/+$/, "") === emailVerificationPath ? "/" : destination;
  }),
  callback: z.boolean().optional(),
  createOrganization: z.literal(true).optional().catch(undefined),
  error: z.string().optional(),
  source: z.literal("google").optional().catch(undefined),
});

function verifiedDestination(destination?: string, createOrganization?: true) {
  const returnTo = destination ?? "/";
  return createOrganization
    ? `/create-organization?${new URLSearchParams({ returnTo })}`
    : returnTo;
}

function signInDestination(destination?: string, createOrganization?: true) {
  return createOrganization
    ? buildEmailVerificationPath(destination, { createOrganization })
    : destination;
}

export const Route = createFileRoute("/_welcome/auth/verify-email")({
  validateSearch: verificationSearch,
  beforeLoad: ({ context, search }) => {
    if (!context.requireEmailVerification) {
      throw redirect({ to: "/auth/sign-in", search: { redirect: search.redirect }, replace: true });
    }
    if (search.error) return;
    if (context.session?.user.emailVerified) {
      throw redirect({
        href: verifiedDestination(search.redirect, search.createOrganization),
        reloadDocument:
          !search.createOrganization && search.redirect?.startsWith(`${mcpConsentPath}?`),
        replace: true,
      });
    }
    // Better Auth redirects again for an already-used link without issuing a new session.
    if (search.callback && !context.session) {
      throw redirect({
        to: "/auth/sign-in",
        search: { redirect: signInDestination(search.redirect, search.createOrganization) },
        replace: true,
      });
    }
  },
  head: () => ({ meta: [{ title: "Verify your email | Everr" }] }),
  component: VerifyEmail,
});

function VerifyEmail() {
  const { redirect: destination, error, source, createOrganization } = Route.useSearch();
  const { session } = Route.useRouteContext();
  const prefillEmail = useLocation({
    select: ({ state }) =>
      "verificationEmail" in state && typeof state.verificationEmail === "string"
        ? state.verificationEmail
        : undefined,
  });
  const initialEmail = session?.user.email ?? prefillEmail ?? "";

  const subtitle =
    error === "TOKEN_EXPIRED"
      ? "This verification link has expired. Request a new one below."
      : error
        ? "This verification link is invalid. Request a new one below."
        : createOrganization
          ? "Verify your email before choosing a name and plan for your organization."
          : "Check your inbox for a verification link, or request a new one below.";

  return (
    <main className="flex flex-1 items-center justify-center px-6 py-6 lg:min-h-dvh lg:py-16">
      <div className="w-full max-w-sm space-y-6 lg:space-y-8">
        {session?.user.emailVerified ? (
          <>
            <AuthPageHeader
              title="Email already verified"
              subtitle="To verify another account, log out first."
            />
            <Button
              className="w-full"
              nativeButton={false}
              render={<a href={verifiedDestination(destination, createOrganization)}>Continue</a>}
            />
          </>
        ) : (
          <>
            <AuthPageHeader title="Verify your email" subtitle={subtitle} />
            <VerificationForm
              key={initialEmail}
              initialEmail={initialEmail}
              readOnly={!!session}
              destination={destination}
              createOrganization={createOrganization}
            />

            {!session && (
              <p className="text-center text-sm text-muted-foreground">
                {source === "google" && !error && (
                  <span className="mb-2 block">
                    If Google already verified your email and no link arrives, sign in with Google
                    again.
                  </span>
                )}
                <Link
                  to="/auth/sign-in"
                  search={{ redirect: signInDestination(destination, createOrganization) }}
                  className="font-medium text-foreground hover:underline"
                >
                  Back to sign in
                </Link>
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}

function VerificationForm({
  initialEmail,
  readOnly,
  destination,
  createOrganization,
}: {
  initialEmail: string;
  readOnly: boolean;
  destination?: string;
  createOrganization?: true;
}) {
  const [email, setEmail] = useState(initialEmail);
  const secondsRemaining = useEmailVerificationCooldown(email);
  const verification = useMutation({
    mutationFn: async (address: string) => {
      const result = await authClient.sendVerificationEmail({
        email: address,
        callbackURL: buildEmailVerificationPath(destination, { createOrganization }),
      });
      if (result.error) throw new Error("Could not send a verification link. Try again shortly.");
      startEmailVerificationCooldown(address);
    },
  });

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (verification.isPending || getEmailVerificationCooldown(email)) return;
        verification.mutate(email.trim());
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="verification-email">Email</Label>
        <Input
          id="verification-email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          readOnly={readOnly}
          required
        />
      </div>

      <Button
        type="submit"
        className="w-full"
        disabled={verification.isPending || secondsRemaining > 0}
        loading={verification.isPending}
      >
        {verificationEmailButtonLabel(secondsRemaining)}
      </Button>

      {verification.isSuccess && (
        <output className="block text-sm text-muted-foreground">
          Check your inbox. If this address needs verification, you&apos;ll receive a link to
          continue.
        </output>
      )}
      {verification.isError && (
        <p className="text-sm text-destructive" role="alert">
          Could not send a verification link. Try again shortly.
        </p>
      )}
    </form>
  );
}
