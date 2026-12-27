import { AccountSettings } from "@everr/app/account-settings";
import type { ApplicationPages, OrganizationPageProps } from "@everr/app/composition";
import { getActiveOrgPolicy } from "@everr/app/data/product";
import { OrganizationMembersPage, prefetchMembersPage } from "@everr/app/members";
import { OrganizationGeneralSettings } from "@everr/app/organization-settings";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { useSuspenseQuery } from "@tanstack/react-query";
import { AccountDeletion } from "../../components/account-deletion";
import { MembersUnavailable } from "../../components/members-unavailable";
import { OrganizationDeletion } from "../../components/organization-deletion";

function membersPolicy(organizationId: string) {
  return appQueryOptions({
    queryKey: ["members-policy", organizationId],
    queryFn: () => getActiveOrgPolicy(),
    staleTime: Infinity,
  });
}

function MembersPage({ organizationId }: OrganizationPageProps) {
  const { data: policy } = useSuspenseQuery(membersPolicy(organizationId));
  return policy.canInviteMembers ? <OrganizationMembersPage /> : <MembersUnavailable />;
}

export const pages: ApplicationPages = {
  account: () => (
    <AccountSettings>
      <AccountDeletion />
    </AccountSettings>
  ),
  organizationGeneral: () => (
    <OrganizationGeneralSettings>
      <OrganizationDeletion />
    </OrganizationGeneralSettings>
  ),
  members: {
    async load({ queryClient, organizationId }) {
      const policy = await queryClient.fetchQuery({
        ...membersPolicy(organizationId),
        staleTime: 0,
      });
      if (policy.canInviteMembers) await prefetchMembersPage(queryClient);
    },
    component: MembersPage,
  },
};
