import { layouts } from "@composition/layouts";
import { settings } from "@composition/settings";
import { AppShell } from "@everr/telemetry-explorer/shell";
import { ScrollingPageContainer } from "@everr/ui/components/page-layout";
import { Outlet, useRouteContext } from "@tanstack/react-router";
import {
  ArrowLeft,
  Building2,
  CreditCard,
  GitPullRequest,
  KeyRound,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
} from "lucide-react";
import type { NavGroup } from "#app/lib/navigation.ts";

export const settingsAccent = "[--nav-accent:var(--ctp-pink)]";

/** The Settings shell, shared by the Account page, which needs no
 *  organization, and the Organization pages, which need an admin. */
export function SettingsLayout({
  organization,
}: {
  /** Absent hides the Organization group. `appSettings` is false while the
   *  organization can reach only its billing. */
  organization?: { appSettings: boolean };
}) {
  const { githubEnabled } = useRouteContext({ from: "__root__" });

  const appSettings = Boolean(organization?.appSettings);
  const { billingPath } = settings;
  const organizationItems: NavGroup["items"] = [
    ...(appSettings
      ? [{ title: "General", url: "/settings/organization/general" as const, icon: Building2 }]
      : []),
    ...(organization && billingPath
      ? [{ title: "Billing", url: billingPath, icon: CreditCard }]
      : []),
    ...(appSettings
      ? [
          { title: "Members", url: "/settings/organization/members" as const, icon: Users },
          { title: "API keys", url: "/settings/organization/api-keys" as const, icon: KeyRound },
        ]
      : []),
    ...(appSettings && githubEnabled
      ? [
          {
            title: "Third-party integrations",
            url: "/settings/organization/integrations" as const,
            icon: GitPullRequest,
          },
        ]
      : []),
  ];

  const nav: NavGroup[] = [
    {
      accent: "[--nav-accent:var(--ctp-lavender)]",
      items: [{ title: "Back to app", url: "/", icon: ArrowLeft, exact: true }],
    },
  ];
  if (organizationItems.length > 0)
    nav.push({
      label: "Organization",
      accent: settingsAccent,
      icon: Settings,
      items: organizationItems,
    });
  nav.push({
    label: "Account",
    accent: settingsAccent,
    icon: Settings,
    items: [
      { title: "Profile", url: "/settings/account/profile", icon: UserRound },
      { title: "Security", url: "/settings/account/security", icon: ShieldCheck },
    ],
  });

  return (
    <AppShell sidebarNavLabel="Settings" sidebarFooter={<layouts.UserMenu />} nav={nav}>
      <ScrollingPageContainer>
        <Outlet />
      </ScrollingPageContainer>
    </AppShell>
  );
}
