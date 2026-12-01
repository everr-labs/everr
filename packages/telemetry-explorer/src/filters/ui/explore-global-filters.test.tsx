import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { seedPersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { LogsRepositoryLike } from "../../logs/data/repository";
import type { TracesRepositoryLike } from "../../traces/data/repository";
import { ExploreGlobalFilters } from "./explore-global-filters";

const hourAgo = { from: "now-1h", to: "now" };
const dayAgo = { from: "now-1d", to: "now" };

function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

function reposFor(services: Promise<string[]>) {
  return {
    logsRepo: {
      filterOptions: () => services.then((list) => ({ services: list })),
    } as unknown as LogsRepositoryLike,
    tracesRepo: { listServiceIdentities: async () => [] } as unknown as TracesRepositoryLike,
    metricsRepo: { services: async () => [], environments: async () => [] },
    profilesRepo: { listServices: async () => [], attributeValues: async () => [] },
  };
}

function Filters({
  services,
  timeRange,
}: {
  services: Promise<string[]>;
  timeRange: typeof hourAgo;
}) {
  return (
    <ExploreGlobalFilters
      {...reposFor(services)}
      timeRange={timeRange}
      service={[]}
      environment={[]}
      onServiceChange={vi.fn()}
      onEnvironmentChange={vi.fn()}
    />
  );
}

function renderFilters(queryClient: QueryClient, props: Parameters<typeof Filters>[0]) {
  const tree = (next: Parameters<typeof Filters>[0]) => (
    <QueryClientProvider client={queryClient}>
      <Filters {...next} />
    </QueryClientProvider>
  );
  const view = render(tree(props));
  return { rerender: (next: Parameters<typeof Filters>[0]) => view.rerender(tree(next)) };
}

afterEach(async () => {
  await clearPersistentLocalCache();
});

describe("ExploreGlobalFilters last known options", () => {
  it("opens with the last known services after a reload, then shows the fresh list", async () => {
    await seedPersistentLocalCache([
      [
        ["explore", "union-service-options", hourAgo],
        ["checkout", "web"],
      ],
    ]);
    const fresh = deferred<string[]>();
    renderFilters(new QueryClient(), { services: fresh.promise, timeRange: hourAgo });

    await userEvent.click(screen.getByRole("combobox", { name: /Service/ }));

    expect(await screen.findByText("checkout")).toBeInTheDocument();
    expect(screen.getByText("web")).toBeInTheDocument();

    fresh.resolve(["api", "web"]);

    expect(await screen.findByText("api")).toBeInTheDocument();
    expect(screen.queryByText("checkout")).not.toBeInTheDocument();
  });

  it("keeps the previous list while a new time range loads", async () => {
    await seedPersistentLocalCache();
    const queryClient = new QueryClient();
    const view = renderFilters(queryClient, {
      services: Promise.resolve(["api"]),
      timeRange: hourAgo,
    });
    await userEvent.click(screen.getByRole("combobox", { name: /Service/ }));
    expect(await screen.findByText("api")).toBeInTheDocument();

    const wider = deferred<string[]>();
    view.rerender({ services: wider.promise, timeRange: dayAgo });

    expect(screen.getByText("api")).toBeInTheDocument();

    wider.resolve(["api", "batch"]);
    expect(await screen.findByText("batch")).toBeInTheDocument();
  });
});
