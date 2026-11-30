import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { appQueryOptions, dataQueryOptions, useIsFetchingData } from "./query-options";
import { REFRESH_KEYED } from "./refresh-epoch";

const never = () => new Promise<never>(() => {});

function renderWhile(useLoad: () => void) {
  function Probe() {
    useLoad();
    return <span>{useIsFetchingData() ? "loading data" : "idle"}</span>;
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Probe />
    </QueryClientProvider>,
  );
}

it("reports a data query loading", async () => {
  renderWhile(() => useQuery(dataQueryOptions({ queryKey: ["logs"], queryFn: never })));
  expect(await screen.findByText("loading data")).toBeTruthy();
});

it("keeps a data query's own meta, such as a refresh-keyed chart", async () => {
  const options = dataQueryOptions({ queryKey: ["panel"], queryFn: never, ...REFRESH_KEYED });
  expect(options.meta?.refreshKeyed).toBe(true);
  renderWhile(() => useQuery(options));
  expect(await screen.findByText("loading data")).toBeTruthy();
});

it("ignores app queries, such as session or settings reads", async () => {
  renderWhile(() => useQuery(appQueryOptions({ queryKey: ["session"], queryFn: never })));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByText("idle")).toBeTruthy();
});

// These checks are for the compiler: `tsc --noEmit` fails when a
// `@ts-expect-error` line stops being an error.
it("takes persist only where a stored result is safe to show", () => {
  const list = async () => ["api"];

  appQueryOptions({ queryKey: ["list"], queryFn: list, persist: true });
  appQueryOptions({ queryKey: ["list", "1h"], queryFn: list, persist: { shared: ["list"] } });
  appQueryOptions({ queryKey: ["list"], queryFn: list, refetchInterval: 1000 });

  dataQueryOptions({ queryKey: ["signals"], queryFn: list, persist: true });
  // @ts-expect-error -- a polled query is a live value, not one to remember
  dataQueryOptions({ queryKey: ["logs"], queryFn: list, persist: true, refetchInterval: 1000 });
  // @ts-expect-error -- a polled query is a live value, not one to remember
  appQueryOptions({ queryKey: ["list"], queryFn: list, persist: true, refetchInterval: 1000 });
  // @ts-expect-error -- persist owns the initial data
  appQueryOptions({ queryKey: ["list"], queryFn: list, persist: true, initialData: ["web"] });
  appQueryOptions({
    queryKey: ["run"],
    queryFn: async () => ({ startedAt: new Date() }),
    // @ts-expect-error -- a Date comes back from storage as a string
    persist: true,
  });
  appQueryOptions({
    queryKey: ["totals"],
    queryFn: async () => ({ total: 2 }),
    // @ts-expect-error -- only a list can share an entry across keys
    persist: { shared: ["totals"] },
  });
});
