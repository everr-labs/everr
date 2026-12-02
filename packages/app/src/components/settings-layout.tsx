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

const settingsAccent = "[--nav-accent:var(--ctp-pink)]";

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

  const organizationItems: NavGroup["items"] = [];
  if (organization?.appSettings)
    organizationItems.push({
      title: "General",
      url: "/settings/organization/general",
      icon: Building2,
    });
  if (organization && settings.billingPath)
    organizationItems.push({ title: "Billing", url: settings.billingPath, icon: CreditCard });
  if (organization?.appSettings) {
    organizationItems.push(
      { title: "Members", url: "/settings/organization/members", icon: Users },
      { title: "API keys", url: "/settings/organization/api-keys", icon: KeyRound },
    );
    if (githubEnabled)
      organizationItems.push({
        title: "Third-party integrations",
        url: "/settings/organization/integrations",
        icon: GitPullRequest,
      });
  }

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
