/* oxlint-disable jsx-a11y/prefer-tag-over-role -- Preserve the existing status element and layout during the linter migration. */
import { formatDateTime } from "@everr/ui/lib/timestamp";
import { Badge } from "@everr/ui/components/badge";
import { Button } from "@everr/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@everr/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@everr/ui/components/dialog";
import { Input } from "@everr/ui/components/input";
import { Label } from "@everr/ui/components/label";
import { RetryError } from "@everr/ui/components/retry-error";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { authClient } from "#app/lib/auth-client.ts";
import { accountSessionsQueryOptions } from "./queries";

function deviceName(userAgent: string | null | undefined) {
  if (!userAgent) return "Unknown device";
  const browser = [
    [/Edg\//, "Edge"],
    [/OPR\//, "Opera"],
    [/Firefox\/|FxiOS\//, "Firefox"],
    [/Chrome\/|CriOS\//, "Chrome"],
    [/Safari\//, "Safari"],
  ] as const;
  const name = browser.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (!name) return userAgent;
  const platform = [
    [/Android/, "Android"],
    [/iPhone|iPad/, "iOS"],
    [/Windows/, "Windows"],
    [/Macintosh/, "macOS"],
    [/Linux/, "Linux"],
  ] as const;
  const os = platform.find(([pattern]) => pattern.test(userAgent))?.[1];
  return os ? `${name} on ${os}` : name;
}

/**
 * Signs in again in place. Better Auth lists sessions only for a recent
 * sign-in. The new session replaces this browser's cookie, so the old one is
 * revoked once the list is readable.
 */
function SignInAgain({
  email,
  hasPassword,
  staleSessionId,
  onSignedIn,
}: {
  email: string;
  hasPassword: boolean;
  staleSessionId: string;
  onSignedIn: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const signIn = useMutation({
    mutationFn: async () => {
      const result = await authClient.signIn.email({ email, password });
      if (result.error) throw new Error(result.error.message ?? "Could not sign in.");
      const sessions = await authClient.listSessions();
      const stale = sessions.data?.find((session) => session.id === staleSessionId);
      if (stale) await authClient.revokeSession({ token: stale.token });
      await onSignedIn();
    },
    onSuccess: () => {
      setOpen(false);
      setPassword("");
    },
  });
  const google = useMutation({
    mutationFn: async () => {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: "/settings/account/security",
      });
      if (result.error) throw new Error(result.error.message ?? "Could not sign in with Google.");
    },
  });

  if (!hasPassword)
    return (
      <div className="flex flex-col items-end gap-2">
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          loading={google.isPending}
          onClick={() => google.mutate()}
        >
          Sign in with Google
        </Button>
        {google.error && (
          <p role="alert" className="text-sm text-destructive">
            {google.error.message}
          </p>
        )}
      </div>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setPassword("");
          signIn.reset();
        }
      }}
    >
      <DialogTrigger render={<Button type="button" variant="outline" className="shrink-0" />}>
        Sign in again
      </DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            signIn.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Sign in again</DialogTitle>
            <DialogDescription>Enter the password for {email}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="sessions-password">Password</Label>
            <Input
              id="sessions-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              disabled={signIn.isPending}
              onChange={(event) => {
                setPassword(event.target.value);
                signIn.reset();
              }}
            />
          </div>
          {signIn.error && (
            <p role="alert" className="text-sm text-destructive">
              {signIn.error.message}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!password} loading={signIn.isPending}>
              Sign in
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SessionsSettings({
  userId,
  email,
  hasPassword,
  currentSessionId,
}: {
  userId: string;
  email: string;
  hasPassword: boolean;
  currentSessionId: string;
}) {
  const queryClient = useQueryClient();
  const options = accountSessionsQueryOptions(userId);
  const sessions = useQuery(options);
  const revoke = useMutation({
    mutationFn: async (token: string | null) => {
      const result =
        token === null
          ? await authClient.revokeOtherSessions()
          : await authClient.revokeSession({ token });
      if (result.error) throw new Error(result.error.message ?? "Could not sign out the session.");
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  const hasOtherSessions = sessions.data?.some((session) => session.id !== currentSessionId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Active sessions</CardTitle>
        <CardDescription>
          Manage your browser and CLI sessions. Your current session stays signed in.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {sessions.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading sessions...
          </p>
        )}
        {sessions.data === null && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              Sign in again to see your sessions. Everr lists them only for a recent sign-in.
            </p>
            <SignInAgain
              email={email}
              hasPassword={hasPassword}
              staleSessionId={currentSessionId}
              onSignedIn={() => queryClient.invalidateQueries({ queryKey: options.queryKey })}
            />
          </div>
        )}
        {sessions.isError && (
          <RetryError
            variant="inline"
            title="Could not load sessions"
            message={sessions.error.message}
            onRetry={() => void sessions.refetch()}
          />
        )}
        {sessions.data && (
          <>
            <ul className="divide-y">
              {sessions.data.map((session) => (
                <li
                  key={session.id}
                  className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="break-all text-sm" title={session.userAgent ?? undefined}>
                      {deviceName(session.userAgent)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {session.ipAddress || "Unknown IP address"}
                      {" · Signed in "}
                      <time dateTime={new Date(session.createdAt).toISOString()}>
                        {formatDateTime(session.createdAt, "minute")}
                      </time>
                    </p>
                  </div>
                  {session.id === currentSessionId ? (
                    <Badge variant="secondary" className="shrink-0">
                      Current session
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(session.token)}
                    >
                      Sign out session
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <Button
              type="button"
              variant="outline"
              disabled={!hasOtherSessions || revoke.isPending || sessions.isFetching}
              onClick={() => revoke.mutate(null)}
            >
              Sign out other sessions
            </Button>
          </>
        )}
        {revoke.error && (
          <p role="alert" className="text-sm text-destructive">
            {revoke.error.message}
          </p>
        )}
        {revoke.isSuccess && (
          <p role="status" className="text-sm text-muted-foreground">
            Session sign-out completed.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
