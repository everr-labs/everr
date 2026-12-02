import { appQueryOptions } from "@everr/ui/lib/query-options";
import { getOrgEntitlement } from "./billing";

export const billingEntitlementOptions = (organizationId: string) =>
  appQueryOptions({
    queryKey: ["billing", "entitlement", organizationId],
    queryFn: () => getOrgEntitlement(),
  });
