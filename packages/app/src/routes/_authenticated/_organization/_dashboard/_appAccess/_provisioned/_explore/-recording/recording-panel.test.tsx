import type {
  ClipSubject,
  CoveringClip,
  PlayerPlacement,
} from "@everr/telemetry-explorer/recordings";
import { ResizablePanel, ResizablePanelGroup } from "@everr/ui/components/resizable";
import { refreshPage } from "@everr/ui/lib/refresh-epoch";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const replayers = vi.hoisted(() => {
  class FakeReplayer {
    wrapper = document.createElement("div");
    iframe = document.createElement("iframe");
    calls: string[] = [];
    added: unknown[] = [];
    time = 0;
    private handlers = new Map<string, () => void>();
    constructor(
      readonly events: unknown[],
      readonly config: Record<string, unknown>,
    ) {
      if (state.failures > 0) {
        state.failures--;
        throw new Error("Replayer need at least 2 events.");
      }
      created.push(this);
    }
    play(offset?: number) {
      this.calls.push(`play ${offset}`);
    }
    pause(offset?: number) {
      this.calls.push(`pause ${offset}`);
    }
    on(event: string, handler: () => void) {
      this.handlers.set(event, handler);
    }
    emit(event: string) {
      this.handlers.get(event)?.();
    }
    addEvent(event: unknown) {
      this.added.push(event);
    }
    destroy() {
      this.calls.push("destroy");
    }
    getCurrentTime() {
      return this.time;
    }
  }
  const created: FakeReplayer[] = [];
  const state = { failures: 0 };
  return { FakeReplayer, created, state };
});

vi.mock("@rrweb/replay", () => ({ Replayer: replayers.FakeReplayer }));
vi.mock("#app/data/replay/server.ts", () => ({
  getCoveringClips: vi.fn(),
  getClipEvents: vi.fn(),
}));

import { getClipEvents, getCoveringClips } from "#app/data/replay/server.ts";
import { sessionRecordingsHost } from "./host";

const T = 1_700_000_000_000;

function coveringClip(overrides: Partial<CoveringClip> = {}): CoveringClip {
  return {
    clipId: "clip-1",
    streamId: "stream-1",
    sessionId: "session-1",
    serviceName: "web",
    trigger: "error",
    truncated: false,
    startMs: T,
    endMs: T + 60_000,
    focus: { startMs: T + 25_000, endMs: T + 26_000 },
    ...overrides,
  };
}

const playableEvents = [
  { type: 4, timestamp: T, data: { href: "https://shop.test/" } },
  { type: 2, timestamp: T + 5, data: { node: {} } },
  { type: 3, timestamp: T + 30_000, data: { source: 2 } },
];

function eventsResponse(events: unknown[], status = 200, gaps: unknown[] = []): Response {
  return new Response(JSON.stringify(status === 200 ? { events, gaps } : { error: "x" }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A trace's player sits in the trace view's split; an error's sits inline in its column. */
function renderPlayer(subject: ClipSubject, placement: PlayerPlacement = "split") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = sessionRecordingsHost;
  if (!host) throw new Error("the Cloud product stores recordings");
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      {placement === "split" ? (
        <ResizablePanelGroup orientation="vertical">
          {node}
          <ResizablePanel id="trace">Waterfall</ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        node
      )}
    </QueryClientProvider>
  );
  const view = render(wrap(host.renderPlayer(subject, placement)));
  return {
    queryClient,
    unmount: view.unmount,
    rerender: (next: ClipSubject) => view.rerender(wrap(host.renderPlayer(next, placement))),
  };
}

/** One Clip covers the trace, and its events are `events`. */
function renderClip(events: unknown[] = playableEvents) {
  vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
  vi.mocked(getClipEvents).mockResolvedValue(eventsResponse(events));
  renderPlayer({ kind: "trace", traceId: "t1" });
}

/** Picks the option whose label matches, whatever value the picker gives it. */
const chooseClip = (picker: HTMLElement, label: RegExp) =>
  fireEvent.change(picker, {
    target: { value: (screen.getByRole("option", { name: label }) as HTMLOptionElement).value },
  });
const section = () => screen.findByRole("region", { name: "Session recording" });
/** The trace view's recording row, which opens and closes like the Flamegraph row. */
const toggle = async (expanded: boolean) =>
  fireEvent.click(await screen.findByRole("button", { name: /Session recording/, expanded }));
const openedPlayer = async () => {
  await waitFor(() => expect(replayers.created).toHaveLength(1));
  return replayers.created[0];
};

beforeEach(() => {
  vi.mocked(getCoveringClips).mockReset();
  vi.mocked(getClipEvents).mockReset();
  replayers.created.length = 0;
  replayers.state.failures = 0;
});

describe("session recording panel", () => {
  it("draws nothing when no Clip covers the record", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([]);
    renderPlayer({ kind: "trace", traceId: "t1" });

    await waitFor(() => expect(getCoveringClips).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: "Session recording" })).not.toBeInTheDocument();
  });

  it("shows the Clip in the split as a closed row without loading its events", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip({ truncated: true })]);
    renderPlayer({ kind: "trace", traceId: "t1" });

    const panel = await section();
    expect(getCoveringClips).toHaveBeenCalledWith({ data: { kind: "trace", traceId: "t1" } });
    expect(screen.getByRole("button", { name: /Session recording/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(panel).toHaveTextContent("error trigger");
    expect(panel).not.toHaveTextContent("truncated");
    expect(panel).toHaveTextContent("1:00");
    expect(screen.queryByRole("button", { name: "Play" })).not.toBeInTheDocument();
    expect(getClipEvents).not.toHaveBeenCalled();
  });

  it("starts open inline, held at the lead-in, and closes and opens with Hide and Show", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    vi.mocked(getClipEvents).mockResolvedValue(eventsResponse(playableEvents));
    renderPlayer(
      { kind: "log", streamId: "stream-1", at: "2023-11-14 22:13:45.000000000" },
      "inline",
    );

    const player = await openedPlayer();
    expect(getCoveringClips).toHaveBeenCalledWith({
      data: { kind: "log", streamId: "stream-1", at: "2023-11-14 22:13:45.000000000" },
    });
    expect(getClipEvents).toHaveBeenCalledTimes(1);
    expect(player?.calls).toEqual(["pause 15000"]);
    expect(screen.getByRole("slider", { name: "Seek" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    await waitFor(() =>
      expect(screen.queryByRole("slider", { name: "Seek" })).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(await screen.findByRole("slider", { name: "Seek" })).toBeInTheDocument();
    await waitFor(() => expect(replayers.created).toHaveLength(2));
    expect(replayers.created[1]?.calls).toEqual(["pause 15000"]);
    expect(getClipEvents).toHaveBeenCalledTimes(1);
  });

  it("opens paused at ten seconds before the subject, and plays from the control bar", async () => {
    renderClip();

    await toggle(false);
    const player = await openedPlayer();
    expect(getClipEvents).toHaveBeenCalledWith({
      data: { clipId: "clip-1", startMs: T },
      signal: expect.any(AbortSignal),
    });
    expect(player?.calls).toEqual(["pause 15000"]);
    expect(player?.config).not.toHaveProperty("UNSAFE_replayCanvas");

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(player?.calls.at(-1)).toBe("play 15000");

    if (player) player.time = 17_000;
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(player?.calls.at(-1)).toBe("pause 17000");

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(player?.calls.at(-1)).toBe("play 17000");
    expect(getClipEvents).toHaveBeenCalledTimes(1);
  });

  it("looks up an equal subject once, and another subject again", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    const view = renderPlayer({ kind: "trace", traceId: "t1" });
    await section();

    view.rerender({ kind: "trace", traceId: "t1" });
    view.rerender({ kind: "trace", traceId: "t1" });
    await section();
    expect(getCoveringClips).toHaveBeenCalledTimes(1);

    view.rerender({ kind: "trace", traceId: "t2" });
    await waitFor(() => expect(getCoveringClips).toHaveBeenCalledTimes(2));
  });

  it("offers a choice when several Clips cover the record", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([
      coveringClip(),
      coveringClip({
        clipId: "clip-2",
        trigger: "network",
        startMs: T + 70_000,
        endMs: T + 80_000,
      }),
    ]);
    renderPlayer({ kind: "trace", traceId: "t1" });

    const picker = await screen.findByRole("combobox", { name: "Clip" });
    expect(await section()).toHaveTextContent("error trigger");
    chooseClip(picker, /Clip 2 of 2/);
    expect(await section()).toHaveTextContent("network trigger");
  });

  it("keeps the chosen Clip when one that arrived late sorts before it", async () => {
    const first = coveringClip();
    const second = coveringClip({
      clipId: "clip-2",
      trigger: "network",
      startMs: T + 70_000,
      endMs: T + 80_000,
    });
    vi.mocked(getCoveringClips).mockResolvedValue([first, second]);
    const { queryClient } = renderPlayer({ kind: "trace", traceId: "t1" });
    chooseClip(await screen.findByRole("combobox", { name: "Clip" }), /Clip 2 of 2/);
    expect(await section()).toHaveTextContent("network trigger");

    const late = coveringClip({ clipId: "clip-0", startMs: T - 10_000, endMs: T - 5_000 });
    vi.mocked(getCoveringClips).mockResolvedValue([late, first, second]);
    await act(() => queryClient.invalidateQueries({ queryKey: ["recordings", "covering"] }));

    await waitFor(() => expect(screen.getByRole("combobox", { name: "Clip" })).toHaveLength(3));
    expect(await section()).toHaveTextContent("network trigger");
    expect(screen.getByRole("option", { name: /Clip 3 of 3/, selected: true })).toBeInTheDocument();
  });

  it("explains a Clip that cannot play", async () => {
    renderClip(playableEvents.filter((event) => event.type !== 2));

    await toggle(false);

    expect(
      await screen.findByText("The start of this clip was not received, so it cannot play."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(replayers.created).toHaveLength(0);
  });

  it("explains a Clip with a full snapshot but no Meta event, which rrweb would leave blank", async () => {
    renderClip(playableEvents.filter((event) => event.type !== 4));

    await toggle(false);

    expect(
      await screen.findByText("The start of this clip was not received, so it cannot play."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(replayers.created).toHaveLength(0);
  });

  it("says when the player cannot start, and starts it again on Retry", async () => {
    replayers.state.failures = 1;
    renderClip();

    await toggle(false);

    expect(await screen.findByText("Could not start the player.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const player = await openedPlayer();
    expect(player?.calls).toEqual(["pause 15000"]);
    expect(screen.queryByText("Could not start the player.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
    expect(getClipEvents).toHaveBeenCalledTimes(1);
  });

  it("refits the picture when the recorded viewport resizes", async () => {
    renderClip();

    await toggle(false);
    const player = await openedPlayer();
    const stage = player?.config.root;
    if (!player || !(stage instanceof HTMLElement) || !stage.parentElement) {
      throw new Error("the player is mounted in the stage");
    }
    Object.defineProperty(stage.parentElement, "clientWidth", { value: 500 });
    Object.defineProperty(stage.parentElement, "clientHeight", { value: 500 });
    Object.defineProperty(player.iframe, "offsetWidth", { value: 1000 });
    Object.defineProperty(player.iframe, "offsetHeight", { value: 500 });

    act(() => player.emit("resize"));

    expect(player.wrapper.style.transform).toBe("scale(0.5)");
  });

  it("offers a retry for a Clip whose start was not received", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    vi.mocked(getClipEvents)
      .mockResolvedValueOnce(eventsResponse([]))
      .mockResolvedValueOnce(eventsResponse(playableEvents));
    renderPlayer({ kind: "trace", traceId: "t1" });

    await toggle(false);
    await screen.findByText("The start of this clip was not received, so it cannot play.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await openedPlayer();
    expect(getClipEvents).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("looks again for a Clip that arrived after an empty lookup", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.mocked(getCoveringClips).mockResolvedValueOnce([]).mockResolvedValue([coveringClip()]);
      renderPlayer({ kind: "trace", traceId: "t1" });
      await waitFor(() => expect(getCoveringClips).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("region", { name: "Session recording" })).not.toBeInTheDocument();

      vi.setSystemTime(Date.now() + 60_000);
      act(() => {
        window.dispatchEvent(new Event("visibilitychange"));
      });

      expect(await section()).toHaveTextContent("error trigger");
      expect(getCoveringClips).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads the events of a Clip again when the first answer held none", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
      vi.mocked(getClipEvents)
        .mockResolvedValueOnce(eventsResponse([]))
        .mockResolvedValueOnce(eventsResponse(playableEvents));
      renderPlayer({ kind: "trace", traceId: "t1" });

      await toggle(false);
      await screen.findByText("The start of this clip was not received, so it cannot play.");
      await toggle(true);
      await waitFor(() =>
        expect(screen.queryByText(/start of this clip was not received/)).not.toBeInTheDocument(),
      );

      vi.setSystemTime(Date.now() + 60_000);
      await toggle(false);

      await openedPlayer();
      expect(getClipEvents).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads the events of a Clip again when the first answer reported missing Segments", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
      vi.mocked(getClipEvents)
        .mockResolvedValueOnce(
          eventsResponse(playableEvents, 200, [
            { kind: "index", streamId: "stream-1", after: 1, missing: 1 },
          ]),
        )
        .mockResolvedValueOnce(eventsResponse(playableEvents));
      renderPlayer({ kind: "trace", traceId: "t1" });

      await toggle(false);
      await openedPlayer();
      await toggle(true);
      await waitFor(() =>
        expect(screen.queryByRole("slider", { name: "Seek" })).not.toBeInTheDocument(),
      );

      vi.setSystemTime(Date.now() + 60_000);
      await toggle(false);

      await waitFor(() => expect(getClipEvents).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the player running when a refresh shows the Clip longer, and adds the new events to it", async () => {
    vi.mocked(getCoveringClips)
      .mockResolvedValueOnce([coveringClip({ endMs: T + 30_000 })])
      .mockResolvedValue([coveringClip({ endMs: T + 70_000 })]);
    const later = { type: 3, timestamp: T + 69_000, data: { source: 2 } };
    let answer: (response: Response) => void = () => {};
    vi.mocked(getClipEvents)
      .mockResolvedValueOnce(eventsResponse(playableEvents))
      .mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { queryClient } = renderPlayer({ kind: "trace", traceId: "t1" });
    await toggle(false);
    const player = await openedPlayer();

    act(() => refreshPage(queryClient));
    await waitFor(() => expect(getClipEvents).toHaveBeenCalledTimes(2));

    expect(screen.queryByText("Loading the recording…")).not.toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Seek" })).toBeInTheDocument();

    await act(async () => answer(eventsResponse([...playableEvents, later])));

    await waitFor(() => expect(player?.added).toContainEqual(later));
    expect(replayers.created).toHaveLength(1);
    expect(player?.calls).not.toContain("destroy");
  });

  it("stops the download of a Clip's events when its player goes away", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    let signal: AbortSignal | undefined;
    vi.mocked(getClipEvents).mockImplementation((options) => {
      signal = options?.signal;
      return new Promise(() => {});
    });
    const { unmount } = renderPlayer({ kind: "trace", traceId: "t1" }, "inline");
    await waitFor(() => expect(getClipEvents).toHaveBeenCalledTimes(1));
    expect(signal?.aborted).toBe(false);

    unmount();

    expect(signal?.aborted).toBe(true);
  });

  it("does not load a Clip's events again on a refresh that finds the same Clip", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    vi.mocked(getClipEvents).mockResolvedValue(eventsResponse(playableEvents));
    const { queryClient } = renderPlayer({ kind: "trace", traceId: "t1" });
    await toggle(false);
    await openedPlayer();

    act(() => refreshPage(queryClient));
    await waitFor(() => expect(getCoveringClips).toHaveBeenCalledTimes(2));

    expect(getClipEvents).toHaveBeenCalledTimes(1);
  });

  it("explains a Clip too large to play", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    vi.mocked(getClipEvents).mockResolvedValue(eventsResponse([], 413));
    renderPlayer({ kind: "trace", traceId: "t1" });

    await toggle(false);

    expect(await screen.findByText("This clip is too large to play here.")).toBeInTheDocument();
    expect(getClipEvents).toHaveBeenCalledTimes(1);
  });

  it("does not download a Clip's events when the pointer passes over its row", async () => {
    vi.mocked(getCoveringClips).mockResolvedValue([coveringClip()]);
    renderPlayer({ kind: "trace", traceId: "t1" });

    const row = await screen.findByRole("button", { name: /Session recording/ });
    fireEvent.pointerEnter(row);

    await act(async () => {});
    expect(getClipEvents).not.toHaveBeenCalled();
  });

  it("plays to the Clip's end, past the last event, and a click on the picture plays and pauses", async () => {
    renderClip();

    await toggle(false);
    const player = await openedPlayer();
    expect(player?.events.at(-1)).toMatchObject({ type: 5, timestamp: T + 60_000 });

    const root = player?.config.root;
    if (!(root instanceof HTMLElement)) throw new Error("the player is mounted in the stage");
    fireEvent.click(root);
    expect(player?.calls.at(-1)).toBe("play 15000");
    if (player) player.time = 20_000;
    fireEvent.click(root);
    expect(player?.calls.at(-1)).toBe("pause 20000");
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("restarts from the lead-in once the Clip has finished", async () => {
    renderClip();

    await toggle(false);
    const player = await openedPlayer();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => player?.emit("finish"));

    expect(screen.getByRole("slider", { name: "Seek" })).toHaveValue("60000");
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(player?.calls.at(-1)).toBe("play 15000");
  });

  it("ignores a finish that a closed player's timer fires late", async () => {
    renderClip();

    await toggle(false);
    const player = await openedPlayer();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    if (player) player.time = 17_000;
    await toggle(true);
    await waitFor(() =>
      expect(screen.queryByRole("slider", { name: "Seek" })).not.toBeInTheDocument(),
    );
    expect(player?.calls).toContain("destroy");

    act(() => player?.emit("finish"));
    await toggle(false);

    expect(await screen.findByRole("slider", { name: "Seek" })).toHaveValue("17000");
  });

  it("opens and closes in the split from its row, like the Flamegraph row", async () => {
    renderClip();

    const panel = await section();
    expect(
      screen.getByRole("separator", { name: "Resize session recording and trace" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Seek" })).not.toBeInTheDocument();

    await toggle(false);
    expect(await screen.findByRole("slider", { name: "Seek" })).toBeInTheDocument();

    await toggle(true);
    await waitFor(() =>
      expect(screen.queryByRole("slider", { name: "Seek" })).not.toBeInTheDocument(),
    );
    expect(panel).toHaveTextContent("1:00");
  });
});
