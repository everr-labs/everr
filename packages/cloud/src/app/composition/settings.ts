import type { ApplicationSettings } from "@everr/app/composition";
import { isOrganizationProvisioned } from "../../organization-provisioning/metadata";

export const settings: ApplicationSettings = {
  billingPath: "/settings/organization/billing",
  isAppSettingsAvailable(organization, policy) {
    return isOrganizationProvisioned(organization.metadata) && policy.access !== "suspended";
  },
};
