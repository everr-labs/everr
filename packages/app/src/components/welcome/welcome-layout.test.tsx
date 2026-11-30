import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import {
  readPersistentLocalCache,
  seedPersistentLocalCache,
} from "@everr/ui/testing/persistent-local-cache";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: {
    signOut: ({ fetchOptions }: { fetchOptions: { onSuccess: () => void } }) =>
      Promise.resolve(fetchOptions.onSuccess()),
  },
}));

import { WelcomeLayout } from "./welcome-layout";

afterEach(async () => {
  await clearPersistentLocalCache();
});

it("removes what the browser stored for the organization on log out", async () => {
  await seedPersistentLocalCache([[["dashboards", "list"], ["checkout"]]]);
  expect(await readPersistentLocalCache(["dashboards", "list"])).toEqual(["checkout"]);
  render(<WelcomeLayout signedIn>Welcome</WelcomeLayout>);

  await userEvent.click(screen.getByRole("button", { name: "Log out" }));

  await waitFor(async () =>
    expect(await readPersistentLocalCache(["dashboards", "list"])).toBeUndefined(),
  );
});
