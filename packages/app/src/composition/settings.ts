import type { QueryClient } from "@tanstack/react-query";
import type { ApplicationPath } from "./client";

type Organization = { id: string; metadata: unknown };

export interface ApplicationSettings {
  billingPath?: ApplicationPath;
  /** Loads what `useAppSettingsAvailable` reads, so the sidebar is right on
   *  its first frame. */
  loadAppSettingsAvailability?(queryClient: QueryClient, organization: Organization): Promise<void>;
  /** Whether the Organization pages other than Billing would open. */
  useAppSettingsAvailable(organization: Organization): boolean;
}
