import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { seedPersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient, QueryClientProvider, useSuspenseQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useMatch,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { useCurrentLoaderData } from "./use-current-loader-data";

afterEach(() => localCache.clear());

it("reloads a route whose loader read a stored result that the live one replaced", async () => {
  let answer!: (name: string) => void;
  const live = new Promise<string>((resolve) => {
    answer = resolve;
  });
  const fetchName = vi.fn(() => live);
  const nameQuery = appQueryOptions({
    queryKey: ["dashboard-name"],
    queryFn: fetchName,
    persister: localCache.persister(z.string()),
  });
  await seedPersistentLocalCache([[nameQuery.queryKey, "Stored name"]]);
  const queryClient = new QueryClient();
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    loader: async () => ({ name: await queryClient.ensureQueryData(nameQuery) }),
    component: Page,
  });
  function Page() {
    const { data } = useSuspenseQuery(nameQuery);
    useCurrentLoaderData({ name: data });
    // The route is not in the app's route tree, so its loader data is read untyped.
    return (
      <h1>{useMatch({ strict: false, select: (match) => JSON.stringify(match.loaderData) })}</h1>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={createRouter({
          routeTree: root.addChildren([page]),
          history: createMemoryHistory({ initialEntries: ["/"] }),
        })}
      />
    </QueryClientProvider>,
  );
  expect(
    await screen.findByRole("heading", { name: '{"name":"Stored name"}' }),
  ).toBeInTheDocument();

  answer("Live name");

  expect(await screen.findByRole("heading", { name: '{"name":"Live name"}' })).toBeInTheDocument();
});
