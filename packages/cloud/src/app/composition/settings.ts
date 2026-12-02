import type { ApplicationSettings } from "@everr/app/composition";
import { useQuery } from "@tanstack/react-query";
import { billingEntitlementOptions } from "../../data/billing-options";
import { isOrganizationProvisioned } from "../../organization-provisioning/metadata";

export const settings: ApplicationSettings = {
  billingPath: "/settings/organization/billing",
  async loadAppSettingsAvailability(queryClient, organization) {
    // A failed read leaves the sections hidden; Billing shows the failure.
    await queryClient.ensureQueryData(billingEntitlementOptions(organization.id)).catch(() => {});
  },
  useAppSettingsAvailable,
};

// Billing stays open to a suspended or unprovisioned organization; the other
// sections do not. Live, so a subscription restored from Billing brings them
// back without a navigation.
function useAppSettingsAvailable(organization: { id: string; metadata: unknown }) {
  const { data } = useQuery(billingEntitlementOptions(organization.id));
  return (
    isOrganizationProvisioned(organization.metadata) &&
    data != null &&
    data.appState !== "suspended"
  );
}
