import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("#app/db/client.ts", () => ({ db: {} }));
vi.mock("./configuration", () => ({ getGithubConfiguration: () => undefined }));
vi.mock("../../server/github-events/enqueue", () => ({
  enqueueWebhookEvent: vi.fn(),
}));

import { auth } from "#app/identity/server.ts";
import { getGithubAppInstallStatus } from "../../data/github";
import { enqueueWebhookEvent } from "../../server/github-events/enqueue";
import { handleGitHubWebhookRequest } from "../../server/github-events/webhook";
import { handleInstallCallback } from "./install-callback";
import { handleInstallStart } from "./install-start";

describe("disabled GitHub integration", () => {
  it.each([handleInstallStart, handleInstallCallback, handleGitHubWebhookRequest])(
    "rejects HTTP entrypoints before doing integration work",
    async (handle) => {
      vi.clearAllMocks();
      const result = await handle(new Request("http://localhost/github"));
      expect(result.status).toBe(404);
      expect(auth.api.getSession).not.toHaveBeenCalled();
      expect(enqueueWebhookEvent).not.toHaveBeenCalled();
    },
  );
  it("rejects integration data requests", async () => {
    await expect(getGithubAppInstallStatus()).rejects.toMatchObject({ isNotFound: true });
  });
});
