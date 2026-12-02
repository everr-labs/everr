import type { ApplicationPath } from "./client";
import type { OrganizationPolicy } from "./policy";

type Organization = { id: string; metadata: unknown };

export interface ApplicationSettings {
  billingPath?: ApplicationPath;
  /** Whether the Organization pages other than Billing would open. */
  isAppSettingsAvailable(organization: Organization, policy: OrganizationPolicy): boolean;
}
