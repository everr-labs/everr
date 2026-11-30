import { scopePersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";

// Private to this module, and its literal is banned elsewhere by lint: the
// header is client input and must never select an organization.
const EXPECTED_ORGANIZATION_HEADER = "x-everr-expected-organization";
export const ORGANIZATION_CHANGED = "Active organization changed";

// A deploy can change the shape of a stored result, so the persistent local
// cache never gives one build what another stored. Image builds set the
// version. Development and a build without one share "dev".
const BUILD = import.meta.env.VITE_SERVICE_VERSION || "dev";

// Every tab shares one session, active organization included, so it can change
// under a page that still shows the previous organization. Server functions
// compare the organization the page shows with the session's and refuse a
// mismatch, so this page never reads or changes the other organization's data.
let expectedOrganizationId: string | undefined;

/**
 * Set by the route guards: the organization and user the page being opened
 * shows, or undefined until a guard names them. The expected-organization
 * header and the scope of the persistent local cache both come from it, so a
 * stored result always belongs to the organization its request named. A no-op
 * on the server, where it would be shared by every request.
 */
export function expectOrganization(page: { organizationId: string; userId: string } | undefined) {
  if (typeof window === "undefined") return;
  expectedOrganizationId = page?.organizationId;
  scopePersistentLocalCache(page && { ...page, build: BUILD });
}

export function expectedOrganizationHeaders(): Record<string, string> | undefined {
  return expectedOrganizationId
    ? { [EXPECTED_ORGANIZATION_HEADER]: expectedOrganizationId }
    : undefined;
}

/**
 * A staleness check, not authorization: the client controls this header, so it
 * can only refuse a request, never choose the organization it acts on.
 */
export function pageShowsAnotherOrganization(headers: Headers, organizationId: string) {
  const expected = headers.get(EXPECTED_ORGANIZATION_HEADER);
  return expected !== null && expected !== "" && expected !== organizationId;
}
