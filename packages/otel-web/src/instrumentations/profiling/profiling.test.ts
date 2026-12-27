import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { WebSDK } from "../../client.js";
import type { Instrumentation, InstrumentationContext } from "../runtime.js";
import { profiling } from "./index.js";

// A JS Self-Profiling stand-in. Each test writes the trace that the profiler
// gives at its stop.
class FakeProfiler extends EventTarget {
  static all: FakeProfiler[] = [];
  readonly sampleInterval = 10;
  trace: ProfilerTrace = { frames: [], resources: [], stacks: [], samples: [] };
  stopped = false;
  constructor() {
    super();
    FakeProfiler.all.push(this);
  }
  stop(): Promise<ProfilerTrace> {
    this.stopped = true;
    return Promise.resolve(this.trace);
  }
}

const APP = "https://app.example/assets/app.min.js";
const origin = () => performance.timeOrigin;

// Two functions of a minified bundle on line 1: `e` at column 11 calls an
// anonymous function at column 42.
const minifiedTrace = (timestamps: { at: number; js: boolean }[]): ProfilerTrace => ({
  resources: [APP],
  frames: [
    { name: "e", resourceId: 0, line: 1, column: 11 },
    { name: "", resourceId: 0, line: 1, column: 42 },
  ],
  stacks: [{ frameId: 0 }, { frameId: 1, parentId: 0 }],
  samples: timestamps.map(({ at, js }) => ({
    timestamp: at - origin(),
    ...(js ? { stackId: 1 } : {}),
  })),
});

let sdk: WebSDK | undefined;
let ctx: InstrumentationContext | undefined;
let sent: { signal: string; body: string }[] = [];

function start(...instrumentations: Instrumentation[]) {
  sent = [];
  sdk = new WebSDK({
    serviceName: "shop",
    send: (signal, body) => {
      sent.push({ signal, body });
    },
    instrumentations: [
      (context) => {
        ctx = context;
      },
      ...instrumentations,
    ],
  });
}

const endedSpan = (name: string, startTime: number, endTime: number) => {
  const span = ctx?.tracer.startSpan(name, { startTime });
  span?.end(endTime);
  return span?.spanContext();
};

const slowInteraction = (startTime: number, endTime: number) =>
  endedSpan("slow_interaction", startTime, endTime);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const profiles = () =>
  sent
    .filter((item) => item.signal === "profiles")
    .map((item) => {
      const payload = JSON.parse(item.body);
      const resource = payload.resourceProfiles[0];
      return {
        resource: resource.resource.attributes,
        profile: resource.scopeProfiles[0].profiles[0],
        dictionary: payload.dictionary,
      };
    });

// The sample rows with their frames resolved, leaf first.
const rows = ({ profile, dictionary }: ReturnType<typeof profiles>[number]) => {
  const text = (index: number | undefined) => dictionary.stringTable[index ?? 0];
  return profile.samples.map(
    (sample: {
      stackIndex: number;
      linkIndex: number;
      values: number[];
      timestampsUnixNano: string[];
    }) => ({
      frames: dictionary.stackTable[sample.stackIndex].locationIndices.map((index: number) => {
        const location = dictionary.locationTable[index];
        const [line] = location.lines;
        const fn = dictionary.functionTable[line.functionIndex];
        return {
          name: text(fn.nameStrindex),
          file: text(fn.filenameStrindex),
          address: location.address,
          line: line.line,
          column: line.column,
        };
      }),
      link: dictionary.linkTable[sample.linkIndex],
      values: sample.values,
      timestamps: sample.timestampsUnixNano,
    }),
  );
};

const nanos = (epochMs: number) => `${Math.round(epochMs * 1000)}000`;

afterEach(async () => {
  await sdk?.shutdown();
  sdk = undefined;
  ctx = undefined;
  FakeProfiler.all = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("profiling()", () => {
  it("sends the samples of a slow interaction as a wall profile linked to its span", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([
      { at: t - 50, js: true }, // before the span
      { at: t + 10, js: true },
      { at: t + 20, js: false },
      { at: t + 30, js: true },
      { at: t + 400, js: true }, // after the span
    ]);

    const span = slowInteraction(t, t + 300);
    await settle();

    const [sentProfile, ...rest] = profiles();
    expect(rest).toEqual([]);
    expect(sentProfile.resource).toContainEqual({
      key: "service.name",
      value: { stringValue: "shop" },
    });
    const { profile, dictionary } = sentProfile;
    const text = (index: number) => dictionary.stringTable[index];
    expect(text(profile.sampleType.typeStrindex)).toBe("wall");
    expect(text(profile.sampleType.unitStrindex)).toBe("nanoseconds");
    expect(profile.periodType).toEqual(profile.sampleType);
    expect(profile.period).toBe(10_000_000);
    expect(profile.timeUnixNano).toBe(`${t}000000`);
    expect(profile.durationNano).toBe(300_000_000);
    expect(profile.profileId).toMatch(/^[0-9a-f]{32}$/);

    const link = { traceId: span?.traceId, spanId: span?.spanId };
    const minified = [
      { name: "(anonymous)", file: APP, address: 42, line: 1, column: 42 },
      { name: "e", file: APP, address: 11, line: 1, column: 11 },
    ];
    expect(rows(sentProfile)).toEqual([
      {
        frames: minified,
        link,
        values: [10_000_000, 10_000_000],
        timestamps: [nanos(t + 10), nanos(t + 30)],
      },
      {
        frames: [{ name: "(program)", file: "", address: 0, line: 0, column: 0 }],
        link,
        values: [10_000_000],
        timestamps: [nanos(t + 20)],
      },
    ]);
  });

  it("keeps a profiler running after each harvest", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([{ at: t + 10, js: true }]);

    slowInteraction(t, t + 300);
    await settle();

    expect(FakeProfiler.all.map((profiler) => profiler.stopped)).toEqual([true, false]);
  });

  it("links each sample to the span whose window contains it, in one profile for the spans that end together", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([
      { at: t + 10, js: true },
      { at: t + 510, js: true },
    ]);

    const first = slowInteraction(t, t + 300);
    const second = slowInteraction(t + 500, t + 800);
    await settle();

    const [sentProfile, ...rest] = profiles();
    expect(rest).toEqual([]);
    expect(sentProfile.profile.timeUnixNano).toBe(`${t}000000`);
    expect(sentProfile.profile.durationNano).toBe(800_000_000);
    expect(rows(sentProfile).map((row: { link: unknown }) => row.link)).toEqual([
      { traceId: first?.traceId, spanId: first?.spanId },
      { traceId: second?.traceId, spanId: second?.spanId },
    ]);
  });

  it("profiles a span that the app names in `spans`", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling({ spans: ["linearlite.filter"] }));
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([{ at: t + 10, js: true }]);

    const filter = endedSpan("linearlite.filter", t, t + 300);
    await settle();

    expect(rows(profiles()[0]).map((row: { link: unknown }) => row.link)).toEqual([
      { traceId: filter?.traceId, spanId: filter?.spanId },
    ]);
  });

  it("ignores a span that the app names when `spans` is not set", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([{ at: t + 10, js: true }]);

    endedSpan("linearlite.filter", t, t + 300);
    await settle();

    expect(profiles()).toEqual([]);
  });

  it("links a sample inside overlapping windows to the innermost one", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling({ spans: ["linearlite.load", "linearlite.filter"] }));
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([
      { at: t + 100, js: true },
      { at: t + 300, js: true },
      { at: t + 600, js: true },
    ]);

    // The outer span is the first window of the harvest.
    const load = endedSpan("linearlite.load", t, t + 1_000);
    const filter = endedSpan("linearlite.filter", t + 200, t + 400);
    await settle();

    const [sentProfile, ...rest] = profiles();
    expect(rest).toEqual([]);
    expect(
      rows(sentProfile).map((row: { link: unknown; timestamps: string[] }) => [
        row.link,
        row.timestamps,
      ]),
    ).toEqual([
      [{ traceId: load?.traceId, spanId: load?.spanId }, [nanos(t + 100), nanos(t + 600)]],
      [{ traceId: filter?.traceId, spanId: filter?.spanId }, [nanos(t + 300)]],
    ]);
  });

  it("weights each sample by the time until the next one, at most one period", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([
      { at: t + 100, js: true },
      { at: t + 100.5, js: true },
      { at: t + 102, js: true },
      { at: t + 130, js: true },
    ]);

    slowInteraction(t, t + 300);
    await settle();

    const [row] = rows(profiles()[0]);
    expect(row.values).toEqual([500_000, 1_500_000, 10_000_000, 10_000_000]);
  });

  it("keeps the early samples of a span that stays open across several harvests", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling({ spans: ["linearlite.load", "linearlite.filter"] }));
    const t = Math.round(origin()) + 1_000;
    const [first] = FakeProfiler.all;
    first.trace = minifiedTrace([
      { at: t + 10, js: true },
      { at: t + 150, js: true },
    ]);
    endedSpan("linearlite.filter", t + 100, t + 200);
    await settle();
    FakeProfiler.all[1].trace = minifiedTrace([{ at: t + 350, js: true }]);
    endedSpan("linearlite.filter", t + 300, t + 400);
    await settle();
    FakeProfiler.all[2].trace = minifiedTrace([{ at: t + 600, js: true }]);

    const load = endedSpan("linearlite.load", t, t + 1_000);
    await settle();

    const loadProfile = profiles()[2];
    expect(
      rows(loadProfile)
        .filter((row: { link: { spanId: string } }) => row.link.spanId === load?.spanId)
        .flatMap((row: { timestamps: string[] }) => row.timestamps)
        .sort(),
    ).toEqual([nanos(t + 10), nanos(t + 150), nanos(t + 350), nanos(t + 600)]);
  });

  it("keeps the samples of a window that spans a full buffer", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    const [full] = FakeProfiler.all;
    full.trace = minifiedTrace([{ at: t + 10, js: true }]);
    full.dispatchEvent(new Event("samplebufferfull"));
    await settle();
    expect(profiles()).toEqual([]);
    FakeProfiler.all[1].trace = minifiedTrace([{ at: t + 20, js: false }]);

    slowInteraction(t, t + 300);
    await settle();

    expect(
      rows(profiles()[0]).map((row: { frames: { name: string }[] }) => row.frames[0].name),
    ).toEqual(["(anonymous)", "(program)"]);
  });

  it("sends nothing when no sample falls inside a slow interaction", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([{ at: t + 900, js: true }]);

    slowInteraction(t, t + 300);
    ctx?.tracer.startSpan("checkout", { startTime: t + 800 }).end(t + 1000);
    await settle();

    expect(profiles()).toEqual([]);
  });

  it("does nothing in a browser without the Profiler API", async () => {
    start(profiling());
    const t = Math.round(origin()) + 1_000;

    expect(() => slowInteraction(t, t + 300)).not.toThrow();
    await settle();

    expect(profiles()).toEqual([]);
  });

  it("does nothing, with a warning in dev only, when the Document-Policy refuses the profiler", async () => {
    vi.stubGlobal(
      "Profiler",
      class {
        constructor() {
          throw new DOMException("js-profiling is not allowed", "NotAllowedError");
        }
      },
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    slowInteraction(t, t + 300);
    await settle();
    expect(profiles()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    await sdk?.shutdown();

    sdk = new WebSDK({
      serviceName: "shop",
      send: () => {},
      dev: true,
      instrumentations: [profiling()],
    });

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("stops the profiler at shutdown and sends no later profile", async () => {
    vi.stubGlobal("Profiler", FakeProfiler);
    start(profiling());
    const t = Math.round(origin()) + 1_000;
    FakeProfiler.all[0].trace = minifiedTrace([{ at: t + 10, js: true }]);

    await sdk?.shutdown();
    slowInteraction(t, t + 300);
    await settle();

    expect(FakeProfiler.all.map((profiler) => profiler.stopped)).toEqual([true]);
    expect(profiles()).toEqual([]);
  });
});
