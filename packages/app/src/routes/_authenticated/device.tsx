import { productUI } from "@composition/ui";
import { Button } from "@everr/ui/components/button";
import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { authClient } from "#app/lib/auth-client.ts";
import { decideDevice } from "#app/lib/device-auth.ts";

export const Route = createFileRoute("/_authenticated/device")({
  staticData: { authEntry: "/auth/sign-up" },
  validateSearch: z.object({
    user_code: z.string().min(1, "Missing device code"),
  }),
  component: CliDeviceApprovalPage,
  errorComponent: DeviceApprovalError,
});

function CliDeviceApprovalPage() {
  const { user_code: userCode } = Route.useSearch();
  const { session } = Route.useRouteContext();
  const deviceCode = userCode.toUpperCase();
  return (
    <DeviceApproval
      key={`${deviceCode}:${session.user.id}`}
      deviceCode={deviceCode}
      user={session.user}
    />
  );
}

function DeviceApproval({
  deviceCode,
  user,
}: {
  deviceCode: string;
  user: { id: string; email: string };
}) {
  const [status, setStatus] = useState<"idle" | "approved" | "denied" | "error" | "reload">("idle");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function submit(action: "approve" | "deny" | "sign-out") {
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      if (action === "sign-out") {
        const { error } = await authClient.signOut();
        if (error) throw new Error(error.message ?? "Could not sign out.");
        await clearPersistentLocalCache();
        const redirect = new URLSearchParams({
          redirect: window.location.pathname + window.location.search,
        });
        window.location.assign(`/auth/sign-in?${redirect}`);
        return;
      }

      const result = await decideDevice(action, deviceCode, user.id);
      if (!result.ok) {
        setErrorMessage(result.message);
        setStatus(result.reload ? "reload" : "error");
        return;
      }

      setStatus(action === "approve" ? "approved" : "denied");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not complete the request.");
      setStatus("error");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="bg-muted/20 flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-2xl">
        <h1 className="text-center text-4xl font-semibold tracking-tight">Authenticate Device</h1>
        {status !== "reload" ? (
          <p className="text-muted-foreground mt-3 text-center text-base">
            Signed in as {user.email}
          </p>
        ) : null}

        <section className="bg-background mt-10 rounded-2xl border px-6 py-10 sm:px-12">
          {status === "idle" || status === "error" ? (
            <>
              <p className="text-center text-[32px] leading-none font-semibold uppercase sm:text-[56px]">
                {deviceCode.split("").join(" ")}
              </p>
              <p className="text-muted-foreground mt-6 text-center text-base">
                Confirm this code matches the one shown in your terminal.
              </p>
              <p className="text-muted-foreground mt-3 text-center text-sm">
                Approving gives the Everr CLI access to your organizations according to your
                permissions.
              </p>

              <div className="mt-10 grid grid-cols-2 gap-4">
                <Button
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => void submit("deny")}
                >
                  Deny
                </Button>
                <Button disabled={isSubmitting} onClick={() => void submit("approve")}>
                  Confirm
                </Button>
              </div>

              <div className="mt-4 text-center">
                <Button
                  variant="link"
                  disabled={isSubmitting}
                  onClick={() => void submit("sign-out")}
                >
                  Sign out
                </Button>
              </div>

              {status === "error" ? (
                <p role="alert" className="text-destructive mt-4 text-center text-sm">
                  {errorMessage} <productUI.DeviceLoginRecovery />
                </p>
              ) : null}
            </>
          ) : null}

          {status === "reload" ? (
            <div className="text-center">
              <p role="alert" className="text-destructive mb-4">
                {errorMessage}
              </p>
              <Button onClick={() => window.location.reload()}>Reload page</Button>
            </div>
          ) : null}

          {status === "approved" ? (
            <div className="py-12 text-center">
              <p className="text-2xl font-semibold">Device approved</p>
              <p className="text-muted-foreground mt-3 text-base">
                You can return to your terminal.
              </p>
            </div>
          ) : null}

          {status === "denied" ? (
            <div className="py-12 text-center">
              <p className="text-2xl font-semibold">Request denied</p>
              <p className="text-muted-foreground mt-3 text-base">
                The sign-in request was denied. You can close this page.
              </p>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function DeviceApprovalError() {
  return (
    <main className="bg-muted/20 flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-2xl">
        <section className="bg-background rounded-2xl border px-6 py-10 text-center sm:px-12">
          <p className="text-2xl font-semibold">Invalid device request</p>
          <p className="text-muted-foreground mt-3 text-base">
            This approval link is missing its device code. Please try again
          </p>
        </section>
      </div>
    </main>
  );
}
