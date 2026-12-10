export const emailVerificationPath = "/auth/verify-email";
export const emailVerificationCooldownSeconds = 30;

export function buildEmailVerificationPath(redirect?: string) {
  const search = new URLSearchParams();
  if (redirect && redirect !== "/") search.set("redirect", redirect);
  search.set("callback", "true");
  return `${emailVerificationPath}?${search}`;
}
