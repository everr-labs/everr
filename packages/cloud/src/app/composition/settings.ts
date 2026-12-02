import type { ApplicationSettings } from "@everr/app/composition";
import { useQuery } from "@tanstack/react-query";
import { useMatch } from "@tanstack/react-router";
import { billingEntitlementOptions } from "../../data/billing-options";
import { isOrganizationProvisioned } from "../../organization-provisioning/metadata";

export const settings: ApplicationSettings = {
  billingPath: "/settings/billing",
  useAppSettingsAvailable,
};

function useAppSettingsAvailable(organization: { id: string; metadata: unknown }) {
  const isBilling =
    useMatch({
      from: "/_authenticated/_organization/settings/billing",
      shouldThrow: false,
      select: () => true,
    }) ?? false;
  const { data } = useQuery({ ...billingEntitlementOptions(organization.id), enabled: isBilling });
  return (
    !isBilling ||
    (isOrganizationProvisioned(organization.metadata) &&
      data != null &&
      data.appState !== "suspended")
  );
}
