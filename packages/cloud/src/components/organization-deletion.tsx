import { authClient } from "@everr/app/identity/client";
import { isOrganizationOwner } from "@everr/app/identity/roles";
import { applyAccessChange } from "@everr/app/lib/route-access-cache";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@everr/ui/components/alert-dialog";
import { Button } from "@everr/ui/components/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@everr/ui/components/card";
import { Input } from "@everr/ui/components/input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import { useState } from "react";

export function OrganizationDeletion() {
  const { organization, memberRole } = useRouteContext({
    from: "/_authenticated/settings/organization",
  });
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState("");
  const remove = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.organization.delete({ organizationId: organization.id });
      if (error) throw new Error(error.message ?? "We couldn't delete the organization right now.");
    },
    onSuccess: async () => {
      authClient.$store.notify("$activeOrgSignal");
      authClient.$store.notify("$listOrg");
      await applyAccessChange(queryClient, router, "/");
    },
  });

  if (!isOrganizationOwner(memberRole)) return null;
  const isConfirmed = confirmation === organization.name;

  return (
    <Card className="border-destructive/40">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle>Danger Zone</CardTitle>
          <CardDescription>
            Deleting the organization removes its members, API keys, and telemetry data. This cannot
            be undone
          </CardDescription>
        </div>
        <AlertDialog
          onOpenChange={(open) => {
            if (open) return;
            setConfirmation("");
            remove.reset();
          }}
        >
          <AlertDialogTrigger render={<Button variant="destructive" size="lg" />}>
            Delete organization
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete organization</AlertDialogTitle>
              <AlertDialogDescription>
                Type <strong>{organization.name}</strong> to confirm permanent deletion of the
                organization and all of its data. An active subscription ends immediately, without a
                refund
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="flex flex-col gap-2">
              <label htmlFor="delete-organization-confirmation" className="text-xs font-medium">
                Organization name
              </label>
              <Input
                id="delete-organization-confirmation"
                autoComplete="off"
                placeholder={organization.name}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
              {remove.error ? (
                <p className="text-xs text-destructive" role="alert">
                  {remove.error.message}
                </p>
              ) : null}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={!isConfirmed || remove.isPending}
                onClick={() => remove.mutate()}
              >
                {remove.isPending ? "Deleting..." : "Delete permanently"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardHeader>
    </Card>
  );
}
