import { Button } from "@everr/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@everr/ui/components/card";
import { Input } from "@everr/ui/components/input";
import { Label } from "@everr/ui/components/label";
import { PageHeader } from "@everr/ui/components/page-layout";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { renameOrganization } from "#app/data/organization-settings.ts";
import { authClient } from "#app/lib/auth-client.ts";
import { mutationStatus } from "#app/lib/mutation-status.ts";
import type { getActiveOrganizationAccess } from "#app/data/organization-access.ts";
import { organizationAccessKey, updateRouteAccess } from "#app/lib/route-access-cache.ts";

export function OrganizationGeneralSettings({ children }: { children?: ReactNode }) {
  const { organization } = useRouteContext({ from: "/_authenticated/settings/organization" });
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader title="General" />
      <OrganizationNameForm key={organization.id} />
      {children}
    </div>
  );
}

function OrganizationNameForm() {
  const { organization, session } = useRouteContext({
    from: "/_authenticated/settings/organization",
  });
  const router = useRouter();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? organization.name;
  const save = useMutation({
    mutationFn: (name: string) => renameOrganization({ data: { name } }),
    onSuccess: async ({ name }) => {
      updateRouteAccess<Awaited<ReturnType<typeof getActiveOrganizationAccess>>>(
        queryClient,
        organizationAccessKey(session),
        (access) =>
          access?.status === "available"
            ? { ...access, organization: { ...access.organization, name } }
            : access,
      );
      // The rename went through the scoped server function rather than the
      // Better Auth client, so refresh its active organization and list too.
      authClient.$store.notify("$activeOrgSignal");
      authClient.$store.notify("$listOrg");
      await router.invalidate();
      setDraft(null);
    },
  });
  const canSave = !save.isPending && Boolean(name.trim()) && name.trim() !== organization.name;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Organization details</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="max-w-md space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) save.mutate(name.trim());
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="organization-name">Organization name</Label>
            <Input
              id="organization-name"
              autoComplete="organization"
              required
              maxLength={100}
              value={name}
              disabled={save.isPending}
              onChange={(event) => {
                setDraft(event.target.value);
                save.reset();
              }}
            />
          </div>
          {save.error && (
            <p role="alert" className="text-sm text-destructive">
              {save.error.message}
            </p>
          )}
          {save.isSuccess && (
            <output className="block text-sm text-muted-foreground">
              Organization name saved.
            </output>
          )}
          <Button
            type="submit"
            disabled={!canSave}
            loading={save.isPending}
            status={mutationStatus(save)}
          >
            Save changes
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
