import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { clearPersistentLocalCache, scopePersistentLocalCache } from "./persistent-local-cache";
import { appQueryOptions } from "./query-options";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("ignores a scope set on the server, where every request shares the module", async () => {
  expect(typeof window).toBe("undefined");
  scopePersistentLocalCache({ build: "build-1", userId: "user-1", organizationId: "org-a" });
  // A storage to watch: with a scope, the fetch below would read and write it.
  const localStorage = { getItem: vi.fn(() => null), setItem: vi.fn() };
  vi.stubGlobal("window", { localStorage });

  const list = await new QueryClient().fetchQuery(
    appQueryOptions({ queryKey: ["dashboards", "list"], queryFn: () => ["api"], persist: true }),
  );

  expect(list).toEqual(["api"]);
  expect(localStorage.getItem).not.toHaveBeenCalled();
  expect(localStorage.setItem).not.toHaveBeenCalled();
});

it("clears nothing, and does not throw, without a window", () => {
  expect(() => clearPersistentLocalCache()).not.toThrow();
});
