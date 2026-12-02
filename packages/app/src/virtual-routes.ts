/**
 * Route modules the virtual route config places. Their leading `-` keeps
 * TanStack's file scan from also mounting them where they sit.
 */
export const virtualRouteFiles = {
  welcome: "routes/-_welcome.tsx",
  signedIn: "routes/_welcome/-_signedIn.tsx",
  authenticated: "routes/-_authenticated.tsx",
  settings: "routes/_authenticated/-settings.tsx",
  organizationSettings: "routes/_authenticated/settings/-organization.tsx",
  organization: "routes/_authenticated/-_organization.tsx",
  organizationDashboard: "routes/_authenticated/_organization/-_dashboard.tsx",
} as const;
