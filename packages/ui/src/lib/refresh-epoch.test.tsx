import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { refreshPage, usePageRefresh, useRefreshInstant } from "./refresh-epoch";

afterEach(() => {
  vi.useRealTimers();
  setHidden(false);
});

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

function renderPageRefresh(refresh: string) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const result = renderHook(() => usePageRefresh(refresh), { wrapper });
  return { ...result, invalidate };
}

describe("usePageRefresh", () => {
  it("keeps its interval across renders", () => {
    const { rerender, invalidate } = renderPageRefresh("10s");
    vi.advanceTimersByTime(6_000);
    rerender();
    vi.advanceTimersByTime(4_000);

    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("waits until a hidden tab is shown again to refresh, once", () => {
    const { invalidate } = renderPageRefresh("10s");
    setHidden(true);
    vi.advanceTimersByTime(30_000);
    expect(invalidate).not.toHaveBeenCalled();

    setHidden(false);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("waits a full interval after catching up before refreshing again", () => {
    const { invalidate } = renderPageRefresh("10s");
    setHidden(true);
    vi.advanceTimersByTime(25_000);
    setHidden(false);
    vi.advanceTimersByTime(5_000);
    expect(invalidate).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5_000);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("waits a full interval after a manual refresh before refreshing again", () => {
    const { result, invalidate } = renderPageRefresh("10s");
    vi.advanceTimersByTime(8_000);
    act(() => result.current());
    vi.advanceTimersByTime(8_000);
    expect(invalidate).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("doesn't refresh when a tab is shown again before an interval has passed", () => {
    const { invalidate } = renderPageRefresh("10s");
    setHidden(true);
    vi.advanceTimersByTime(5_000);
    setHidden(false);

    expect(invalidate).not.toHaveBeenCalled();
  });

  it("doesn't refresh when a tab is shown again with auto-refresh off", () => {
    const { invalidate } = renderPageRefresh("off");
    setHidden(true);
    vi.advanceTimersByTime(60_000);
    setHidden(false);

    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("useRefreshInstant", () => {
  it("takes a new instant on every refresh and range change", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const client = new QueryClient();
    vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const { result, rerender } = renderHook(({ range }) => useRefreshInstant(range), {
      initialProps: { range: "last 15m" },
    });
    expect(result.current.at).toBe(1_000);

    vi.setSystemTime(2_000);
    rerender({ range: "last 15m" });
    expect(result.current.at).toBe(1_000);

    act(() => refreshPage(client));
    expect(result.current.at).toBe(2_000);

    vi.setSystemTime(3_000);
    act(() => refreshPage(client));
    expect(result.current.at).toBe(3_000);

    vi.setSystemTime(4_000);
    rerender({ range: "last 1h" });
    expect(result.current.at).toBe(4_000);
  });
});
