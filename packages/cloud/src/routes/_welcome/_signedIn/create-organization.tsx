import { returnToSchema } from "@everr/app/common/return-to";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { OrganizationCreation } from "../../../components/organization-creation";
import { getOrganizationCreationOptions } from "../../../data/organizations";

export const Route = createFileRoute("/_welcome/_signedIn/create-organization")({
  validateSearch: z.object({
    returnTo: returnToSchema.default("/"),
  }),
  beforeLoad: ({ context: { session }, search }) => {
    if (!session.user.emailVerified) {
      throw redirect({
        to: "/auth/verify-email",
        search: { redirect: search.returnTo, createOrganization: true },
        replace: true,
      });
    }
  },
  loader: () => getOrganizationCreationOptions(),
  head: () => ({ meta: [{ title: "Everr - Create your organization" }] }),
  component: CreateOrganizationPage,
});

function CreateOrganizationPage() {
  const { canCreateHobby } = Route.useLoaderData();
  const { returnTo } = Route.useSearch();
  return <OrganizationCreation canCreateHobby={canCreateHobby} returnTo={returnTo} />;
}
