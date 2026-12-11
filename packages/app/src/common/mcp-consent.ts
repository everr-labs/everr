export const mcpConsentPath = "/mcp/consent";

export function getMcpVerificationRedirect(search: string) {
  const query = new URLSearchParams(search);
  if (!query.has("sig") || !query.has("ba_param") || !query.has("code_challenge")) return;
  // The consent endpoint checks this signed query and the verified session.
  // Keep the original query intact, including repeated parameters.
  return `${mcpConsentPath}${search}`;
}
