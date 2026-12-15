import { virtualRouteFiles } from "../virtual-routes.ts";

export { requireVerifiedEmailForPage } from "#app/lib/email-verification-access.ts";

const virtualRoutes = new Set<string>(Object.values(virtualRouteFiles).map((file) => `../${file}`));

/** Product route modules for tests that keep topology but replace page bodies:
 *  every scanned route file, plus the ones the virtual route config places. */
export const productRouteFiles = Object.keys(import.meta.glob("../routes/**/*.{ts,tsx}"))
  .filter(
    (path) =>
      virtualRoutes.has(path) ||
      (!/\.test\.[^.]+$/.test(path) &&
        path.split("/").every((segment) => !segment.startsWith("-"))),
  )
  .map((path) => new URL(path, import.meta.url).pathname);

const moduleReference = (path: string) => new URL(path, import.meta.url).pathname;

/** Opaque module references for preserving real routes in composed router tests. */
export const sharedRouteModules = {
  welcome: moduleReference("../routes/-_welcome.tsx"),
  guest: moduleReference("../routes/_welcome/_guest.tsx"),
  signup: moduleReference("../routes/_welcome/_guest/auth/sign-up.tsx"),
  forgotPassword: moduleReference("../routes/_welcome/_guest/auth/forgot-password.tsx"),
  resetPassword: moduleReference("../routes/_welcome/_guest/auth/reset-password.tsx"),
  verification: moduleReference("../routes/_welcome/auth/verify-email.tsx"),
  invitation: moduleReference("../routes/_welcome/invite.$invitationId.tsx"),
  home: moduleReference(
    "../routes/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_padded/index.tsx",
  ),
  root: moduleReference("../routes/__root.tsx"),
  authenticated: moduleReference("../routes/-_authenticated.tsx"),
  organization: moduleReference("../routes/_authenticated/-_organization.tsx"),
  access: moduleReference("../routes/_authenticated/_organization/_dashboard/_appAccess.tsx"),
  provisioned: moduleReference(
    "../routes/_authenticated/_organization/_dashboard/_appAccess/_provisioned.tsx",
  ),
  signedIn: moduleReference("../routes/_welcome/-_signedIn.tsx"),
  logs: moduleReference(
    "../routes/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_explore/logs.tsx",
  ),
  device: moduleReference("../routes/_authenticated/_organization/device.tsx"),
};
