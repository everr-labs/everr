import type { ProductUI } from "@everr/app/composition";
import { authClient } from "@everr/app/identity/client";
import { Button } from "@everr/ui/components/button";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useOrganizationActivation } from "../../components/use-organization-activation";

function PreviewOrganizationSwitch({ organizationId }: { organizationId: string }) {
  const { data: organizations } = authClient.useListOrganizations();
  const target = organizations?.find((org) => org.id === organizationId);
  const activateOrganization = useOrganizationActivation();
  const activate = useMutation({ mutationFn: () => activateOrganization(organizationId) });
  if (!target) return null;

  return (
    <>
      <Button disabled={activate.isPending} onClick={() => activate.mutate()}>
        Switch to {target.name}
      </Button>
      {activate.error && <p role="alert">{activate.error.message}</p>}
    </>
  );
}

export const productUI: ProductUI = {
  PreviewOrganizationSwitch,
  SignInFooter: ({ redirect, email }) => (
    <p className="text-center text-sm text-muted-foreground">
      Don&apos;t have an account?{" "}
      <Link
        to="/auth/sign-up"
        search={{ redirect, email }}
        className="font-medium text-foreground hover:underline"
      >
        Sign up
      </Link>
    </p>
  ),
  DeviceLoginRecovery: () => (
    <>
      Restart <code className="font-mono">everr cloud login</code> from your terminal.
    </>
  ),
};
