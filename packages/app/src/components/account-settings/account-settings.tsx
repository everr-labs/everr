import { PageHeader } from "@everr/ui/components/page-layout";
import type { ReactNode } from "react";
import { PrivacyPreferences } from "#app/components/account-settings/privacy-preferences.tsx";
import { ProfileSettings } from "#app/components/account-settings/profile-settings.tsx";
import { authClient } from "#app/lib/auth-client.ts";
import { useConsent } from "#app/telemetry/consent-context.ts";

/** The Profile page. `children` is the application's account deletion. */
export function AccountSettings({ children }: { children: ReactNode }) {
  const { data: session } = authClient.useSession();
  const consent = useConsent();

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
      <PageHeader title="Profile" lede="Manage your profile and account lifecycle." />
      {session?.user && <ProfileSettings key={session.user.id} user={session.user} />}
      {consent && <PrivacyPreferences {...consent} />}
      {children}
    </div>
  );
}
