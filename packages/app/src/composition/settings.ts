import type { ApplicationPath } from "./client";

export interface ApplicationSettings {
  billingPath?: ApplicationPath;
  useAppSettingsAvailable(organization: { id: string; metadata: unknown }): boolean;
}
