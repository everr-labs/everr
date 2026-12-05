import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { localCache, scopeLocalCache } from "./persistent-local-cache";
import { appQueryOptions } from "./query-options";

it("ignores a scope set on the server, where every request shares the module", async () => {
  expect(typeof window).toBe("undefined");
  scopeLocalCache({ build: "build-1", userId: "user-1", organizationId: "org-a" });
  const queryFn = vi.fn(() => ["api"]);

  const list = await new QueryClient().fetchQuery(
    appQueryOptions({
      queryKey: ["dashboards", "list"],
      queryFn,
      persister: localCache.persister(z.array(z.string())),
    }),
  );

  expect(list).toEqual(["api"]);
  expect(queryFn).toHaveBeenCalledTimes(1);
});

it("clears nothing, and does not throw, without a window", async () => {
  await expect(localCache.clear()).resolves.toBeUndefined();
});
