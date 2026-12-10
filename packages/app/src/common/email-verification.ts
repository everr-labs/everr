export const emailVerificationPath = "/auth/verify-email";
export const emailVerificationCooldownSeconds = 30;

export function buildEmailVerificationPath(
  redirect?: string,
  { createOrganization }: { createOrganization?: boolean } = {},
) {
  const search = new URLSearchParams();
  if (redirect && redirect !== "/") search.set("redirect", redirect);
  if (createOrganization) search.set("createOrganization", "true");
  search.set("callback", "true");
  return `${emailVerificationPath}?${search}`;
}

export function getOrganizationCreationVerification(
  callback: unknown,
): { redirect?: string; createOrganization: true } | undefined {
  if (typeof callback !== "string" || !callback.startsWith("/")) return;
  const origin = "https://everr.invalid";
  const url = URL.parse(callback, origin);
  if (
    url?.origin === origin &&
    url.pathname === emailVerificationPath &&
    url.searchParams.get("createOrganization") === "true"
  ) {
    return { redirect: url.searchParams.get("redirect") ?? undefined, createOrganization: true };
  }
}
