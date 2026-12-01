import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("./server", () => ({ getCoveringClips: vi.fn(), getClipEvents: vi.fn() }));

import { clipEventsOptions } from "./options.ts";
import { getClipEvents } from "./server";

const clip = { clipId: "clip-1", startMs: 1_000, endMs: 61_000 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(getClipEvents).mockResolvedValue(
    new Response(JSON.stringify({ events: [{ type: 2, timestamp: 1_000, data: {} }], gaps: [] })),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("clipEventsOptions", () => {
  it("drops a Clip's events within seconds of the last player that showed them", async () => {
    const queryClient = new QueryClient();
    await queryClient.fetchQuery(clipEventsOptions(clip));
    expect(queryClient.getQueryCache().getAll()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });
});
