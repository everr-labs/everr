import { Button } from "@everr/ui/components/button";
import { Separator } from "@everr/ui/components/separator";
import { useState } from "react";
import { siGoogle } from "simple-icons";
import { authClient } from "#app/lib/auth-client.ts";

export function AuthPageHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="text-center">
      <h1 className="text-2xl font-bold tracking-tight font-heading">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{subtitle}</p>
    </div>
  );
}

export function buildPostAuthenticationURL(redirect?: string) {
  return redirect ?? "/";
}

export function buildAuthErrorCallbackURL(
  path: "/auth/sign-in" | "/auth/sign-up",
  search: { redirect?: string; email?: string },
) {
  const params = new URLSearchParams();

  if (search.redirect) {
    params.set("redirect", search.redirect);
  }

  if (search.email) {
    params.set("email", search.email);
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export function AuthProviderSeparator() {
  return (
    <div className="flex items-center gap-3">
      <Separator className="flex-1" />
      <span className="text-xs text-muted-foreground">or</span>
      <Separator className="flex-1" />
    </div>
  );
}

export function AuthPageError({
  error,
  googleError,
}: {
  error: string | null;
  googleError?: string;
}) {
  if (!error && !googleError) return null;

  return (
    <p className="text-xs text-destructive" role="alert">
      {error ??
        (googleError === "account_not_linked"
          ? "We couldn't link your Google account. Sign in with your Everr password first. If prompted, verify your email before trying Google again."
          : "Google sign-in failed. Please try again.")}
    </p>
  );
}

export function GoogleAuthButton({
  callbackURL,
  errorCallbackURL,
  label,
  disabled,
  onError,
}: {
  callbackURL: string;
  errorCallbackURL: string;
  label: string;
  disabled?: boolean;
  onError: (message: string | null) => void;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleGoogleSignIn() {
    onError(null);
    setIsSubmitting(true);

    try {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL,
      });

      if (result.error) {
        onError(result.error.message ?? "Google sign-in failed.");
        setIsSubmitting(false);
      }
    } catch {
      onError("Google sign-in failed.");
      setIsSubmitting(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      className="w-full"
      disabled={disabled || isSubmitting}
      loading={isSubmitting}
      onClick={() => void handleGoogleSignIn()}
    >
      <GoogleIcon />
      {label}
    </Button>
  );
}

function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" data-icon="inline-start">
      <path d={siGoogle.path} />
    </svg>
  );
}
