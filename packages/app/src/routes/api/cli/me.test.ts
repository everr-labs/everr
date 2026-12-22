import { describe, expect, it, vi } from "vite-plus/test";
import { meHandlers } from "#app/routes/api/cli/-me.server.ts";

const configuration = vi.hoisted(() => ({
  endpoint: undefined as string | undefined,
}));
vi.mock("@composition/deployment", () => ({
  deployment: {
    get ingestEndpoint() {
      return configuration.endpoint;
    },
  },
}));

describe("/api/cli/orgs/$orgId/me", () => {
  it.each([
    {
      name: "Alice Smith",
      displayName: "Alice Smith",
      endpoint: "https://telemetry.example.test/otlp",
    },
    { name: "", displayName: "alice@example.com", endpoint: undefined },
  ])(
    "returns the account identity with display name $displayName",
    ({ name, displayName, endpoint }) => {
      configuration.endpoint = endpoint;
      const response = meHandlers.GET({
        context: {
          user: {
            id: "user-alice",
            email: "alice@example.com",
            name,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          organization: { id: "org-active", name: "Active Organization", metadata: null },
          memberRole: "member",
        },
      });

      expect(response.status).toBe(200);
      return expect(response.json()).resolves.toEqual({
        userId: "user-alice",
        organizationId: "org-active",
        email: "alice@example.com",
        name: displayName,
        organizationName: "Active Organization",
        ingestEndpoint: endpoint ?? null,
      });
    },
  );
});
