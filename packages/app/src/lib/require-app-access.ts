import { navigation } from "@composition/navigation";
import type { QueryClient } from "@tanstack/react-query";
import { getActiveOrgPolicy } from "#app/data/product.ts";
import {
  ensureRouteAccess,
  refetchRouteAccess,
  routeAccessQuery,
} from "#app/lib/route-access-cache.ts";

const policyKey = (organizationId: string) => ["policy", organizationId];

export const appAccessQuery = (organizationId: string) =>
  routeAccessQuery(policyKey(organizationId), () => getActiveOrgPolicy());

export async function readAppAccess(
  queryClient: QueryClient,
  organizationId: string,
  href: string,
) {
  const policy = await ensureRouteAccess(queryClient, appAccessQuery(organizationId), href);
  if (policy.access !== "suspended") return policy;

  // A restored subscription can leave a refusal in the cache.
  return (
    (await refetchRouteAccess<typeof policy>(queryClient, policyKey(organizationId))) ?? policy
  );
}

export async function requireAppAccess({
  context: { queryClient, organization },
  location,
}: {
  context: { queryClient: QueryClient; organization: { id: string } };
  location: { href: string };
}) {
  const entitlement = await readAppAccess(queryClient, organization.id, location.href);
  navigation.ensureAppAccess(entitlement);
  return { entitlement };
}
