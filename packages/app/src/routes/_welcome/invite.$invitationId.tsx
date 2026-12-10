/* oxlint-disable jsx-a11y/prefer-tag-over-role -- Preserve the existing status element and layout during the linter migration. */
import { Button } from "@everr/ui/components/button";
import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import {
  type InviteLoaderResult,
  isMemberOfOrg,
  lookupInvitation,
  resolveInvitationLoader,
} from "#app/data/invite.ts";
import { authClient } from "#app/lib/auth-client.ts";
import {
  getEmailVerificationCooldown,
  startEmailVerificationCooldown,
  useEmailVerificationCooldown,
  verificationEmailButtonLabel,
} from "#app/lib/email-verification-cooldown.ts";
import { applyAccessChange } from "#app/lib/route-access-cache.ts";

export const Route = createFileRoute("/_welcome/invite/$invitationId")({
  loader: async ({ context: { session }, params: { invitationId } }) => {
    const lookup = await lookupInvitation({ data: { invitationId } });
    return resolveInvitationLoader({
      invitationId,
      session,
      lookup,
      checkIsMember: async (organizationId) =>
        (await isMemberOfOrg({ data: { organizationId } })).isMember,
    });
  },
  component: AcceptInvitation,
});

function AcceptInvitation() {
  const { invitationId } = Route.useParams();
  const data = Route.useLoaderData();
  const { emailEnabled, session } = Route.useRouteContext();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-8">
        {data.status === "not-found" && <NotFoundContent />}
        {data.status === "inactive" && <InactiveContent data={data} />}
        {data.status === "accepted" && <AcceptedContent data={data} />}
        {data.status === "unauthenticated" && (
          <UnauthenticatedContent invitationId={invitationId} data={data} />
        )}
        {data.status === "accept-ready" &&
          (emailEnabled && !session?.user.emailVerified ? (
            <VerifyEmailContent email={session?.user.email ?? ""} invitationId={invitationId} />
          ) : (
            <AcceptReadyContent data={data} />
          ))}
        {data.status === "wrong-recipient" && (
          <WrongRecipientContent invitationId={invitationId} data={data} />
        )}
      </div>
    </main>
  );
}

function Heading({ title, subtitle }: { title: string; subtitle: string | React.ReactNode }) {
  return (
    <div className="text-center">
      <h1 className="text-2xl font-bold tracking-tight font-heading">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{subtitle}</p>
    </div>
  );
}

function NotFoundContent() {
  return (
    <>
      <Heading
        title="Invitation unavailable"
        subtitle="This invitation link is invalid or has expired."
      />
      <Button
        variant="outline"
        className="w-full"
        nativeButton={false}
        render={<Link to="/">Go home</Link>}
      />
    </>
  );
}

function InactiveContent({ data }: { data: Extract<InviteLoaderResult, { status: "inactive" }> }) {
  const title = data.reason === "expired" ? "Invitation expired" : "Invitation no longer available";
  const subtitle =
    data.reason === "expired"
      ? `Your invitation to ${data.organizationName} has expired. Ask for a new one to join.`
      : `Your invitation to ${data.organizationName} is no longer available.`;

  return (
    <>
      <Heading title={title} subtitle={subtitle} />
      <Button
        variant="outline"
        className="w-full"
        nativeButton={false}
        render={<Link to="/">Go home</Link>}
      />
    </>
  );
}

function AcceptedContent({ data }: { data: Extract<InviteLoaderResult, { status: "accepted" }> }) {
  const title = data.alreadyMember
    ? `You're already in ${data.organizationName}`
    : "Invitation already used";
  const subtitle = data.alreadyMember
    ? "You've already joined this organization."
    : "This invitation has already been accepted.";

  return (
    <>
      <Heading title={title} subtitle={subtitle} />
      <Button className="w-full" nativeButton={false} render={<Link to="/">Go home</Link>} />
    </>
  );
}

function UnauthenticatedContent({
  invitationId,
  data,
}: {
  invitationId: string;
  data: Extract<InviteLoaderResult, { status: "unauthenticated" }>;
}) {
  return (
    <>
      <Heading
        title={`Join ${data.organizationName}`}
        subtitle={
          <>
            {data.inviterName} is inviting you to join
            {data.role ? ` as ${data.role}` : ""}.
          </>
        }
      />
      <div className="flex gap-2">
        <Button
          className="flex-1"
          nativeButton={false}
          render={
            <Link
              to="/auth/sign-in"
              search={{
                redirect: `/invite/${invitationId}`,
                email: data.invitedEmail,
              }}
            />
          }
        >
          Sign in
        </Button>
        <Button
          variant="outline"
          className="flex-1"
          nativeButton={false}
          render={
            <Link
              to="/auth/sign-up"
              search={{
                redirect: `/invite/${invitationId}`,
                email: data.invitedEmail,
              }}
            />
          }
        >
          Create account
        </Button>
      </div>
    </>
  );
}

function VerifyEmailContent({ email, invitationId }: { email: string; invitationId: string }) {
  const { requireEmailVerification } = Route.useRouteContext();
  const secondsRemaining = useEmailVerificationCooldown(requireEmailVerification ? email : "");
  const verification = useMutation({
    mutationFn: async () => {
      const result = await authClient.sendVerificationEmail({
        email,
        callbackURL: `/invite/${invitationId}`,
      });
      if (result.error)
        throw new Error(result.error.message ?? "Could not send verification email.");
      if (requireEmailVerification) startEmailVerificationCooldown(email);
    },
  });
  return (
    <>
      <Heading
        title="Verify your email"
        subtitle={`Verify ${email} before accepting this invitation.`}
      />
      <Button
        className="w-full"
        disabled={verification.isPending || secondsRemaining > 0}
        onClick={() => {
          if (requireEmailVerification && getEmailVerificationCooldown(email)) return;
          verification.mutate();
        }}
      >
        {verification.isPending ? "Sending..." : verificationEmailButtonLabel(secondsRemaining)}
      </Button>
      {verification.isSuccess && (
        <p role="status" className="text-sm text-muted-foreground text-center">
          Check your inbox. The verification link will bring you back here.
        </p>
      )}
      {verification.error && (
        <p role="alert" className="text-sm text-destructive">
          {verification.error.message}
        </p>
      )}
    </>
  );
}

function AcceptReadyContent({
  data,
}: {
  data: Extract<InviteLoaderResult, { status: "accept-ready" }>;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"accept" | "decline" | null>(null);

  async function handleAccept() {
    setError(null);
    setPending("accept");

    try {
      const result = await authClient.organization.acceptInvitation({
        invitationId: data.invitationId,
      });

      if (result.error) {
        setError(result.error.message ?? "Failed to accept invitation. Please try again.");
        return;
      }

      const activation = await authClient.organization.setActive({
        organizationId: data.organizationId,
      });
      if (activation.error) {
        setError(
          activation.error.message ??
            "Invitation accepted, but the organization could not be selected.",
        );
        return;
      }

      await applyAccessChange(queryClient, router, "/");
    } catch {
      setError("An unexpected error occurred. Please try again.");
    } finally {
      setPending(null);
    }
  }

  async function handleDecline() {
    setError(null);
    setPending("decline");

    try {
      const result = await authClient.organization.rejectInvitation({
        invitationId: data.invitationId,
      });

      if (result.error) {
        setError(result.error.message ?? "Failed to decline invitation. Please try again.");
        return;
      }

      await navigate({ to: "/" });
    } catch {
      setError("An unexpected error occurred. Please try again.");
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <Heading
        title={`Join ${data.organizationName}`}
        subtitle={
          <>
            {data.inviterName} is inviting you to join
            {data.role ? ` as ${data.role}` : ""}.
          </>
        }
      />
      <div className="space-y-4">
        {error && (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            className="flex-1"
            onClick={() => void handleAccept()}
            disabled={pending !== null}
            loading={pending === "accept"}
          >
            Accept
          </Button>
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => void handleDecline()}
            disabled={pending !== null}
            loading={pending === "decline"}
          >
            Decline
          </Button>
        </div>
      </div>
    </>
  );
}

function WrongRecipientContent({
  invitationId,
  data,
}: {
  invitationId: string;
  data: Extract<InviteLoaderResult, { status: "wrong-recipient" }>;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isSigningOut, setIsSigningOut] = useState(false);

  async function handleSwitchAccount() {
    setIsSigningOut(true);
    try {
      await authClient.signOut();
      await clearPersistentLocalCache();
      queryClient.clear();
      await navigate({
        to: "/auth/sign-in",
        search: {
          redirect: `/invite/${invitationId}`,
          email: data.invitedEmail,
        },
      });
    } finally {
      setIsSigningOut(false);
    }
  }

  return (
    <>
      <Heading
        title="Wrong account"
        subtitle={
          <>
            This invitation to {data.organizationName} was sent to{" "}
            <span className="font-medium text-foreground">{data.invitedEmail}</span>. Sign in with
            that account to accept it.
          </>
        }
      />
      <Button
        className="w-full"
        onClick={() => void handleSwitchAccount()}
        disabled={isSigningOut}
        loading={isSigningOut}
      >
        Sign in as another account
      </Button>
    </>
  );
}
