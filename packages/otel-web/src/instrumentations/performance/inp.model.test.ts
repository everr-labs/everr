import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createTracer } from "../../pipeline/tracer.js";
import { createSessionContext } from "../../state/session.js";
import { startInp } from "./inp.js";

// A model test for the slow_interaction out.spans and the INP vital. fast-check
// makes a sequence of steps: Event Timing batches, the idle period, the settle
// timer, and hide and show. The test sends them to the real startInp and
// examines the promises after each step:
//
// - one span for each paint,
// - one span for each interaction,
// - each span is slow,
// - a slow INP vital joins to a span by everr.browser.interaction.id,
// - the INP of the first hide is the longest interaction that the observer gave
//   before it. There are fewer than 50 interactions, so p98 is the maximum.
//
// The entries of one interaction come in the sequence of the browser: an entry
// does not start before an earlier entry of its interaction, and does not end
// on an earlier paint. The test skips a generated entry that breaks this rule.

type Span = { id: number; paint: number; latency: number };
// The records of the current run. One object, so that TypeScript does not
// narrow the INP to undefined after the reset at the start of a run.
type Out = { spans: Span[]; inp?: { id: unknown; value: unknown } };
let out: Out = { spans: [] };

const tracer = createTracer((_traceId, _spanId, name, start, end, attrs) => {
  if (name !== "slow_interaction") return;
  out.spans.push({
    id: attrs["everr.browser.interaction.id"] as number,
    paint: Math.round(((end as number) - performance.timeOrigin) / 100) * 100,
    latency: (end as number) - (start as number),
  });
});
const [, page] = createSessionContext(location.href, undefined);
const ctx = {
  emit: (_name: string, attrs?: Record<string, unknown>) => {
    out.inp = {
      id: attrs?.["everr.browser.interaction.id"],
      value: attrs?.["browser.web_vital.value"],
    };
  },
  tracer,
  page,
  onNavigation: () => () => {},
};

let observers: Map<string, (list: { getEntries: () => unknown[] }) => void>;

function stubTiming() {
  observers = new Map();
  vi.stubGlobal(
    "PerformanceEventTiming",
    class {
      get interactionId() {
        return 0;
      }
    },
  );
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      types: string[] = [];
      constructor(public cb: (list: { getEntries: () => unknown[] }) => void) {}
      observe(opts: { type: string }) {
        this.types.push(opts.type);
        observers.set(opts.type, this.cb);
      }
      takeRecords() {
        return [];
      }
      disconnect() {
        for (const t of this.types) observers.delete(t);
      }
    },
  );
}

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value, configurable: true });
}

// Three paints, 100 ms apart. Thus the end of a span gives its paint.
const PAINTS = [1000, 1100, 1200];
const entryArb = fc.record({
  // Two interactions collide more often than three, and two are enough for
  // each promise.
  id: fc.constantFrom(7, 14),
  paint: fc.constantFrom(...PAINTS),
  duration: fc.constantFrom(48, 150, 250, 300, 350, 400),
});
type Entry = { id: number; paint: number; duration: number };
type Step =
  | { op: "batch"; entries: Entry[] }
  | { op: "idle" }
  | { op: "settle" }
  | { op: "hide" }
  | { op: "show" };
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      op: fc.constant("batch" as const),
      entries: fc.array(entryArb, { minLength: 1, maxLength: 2 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ op: "idle" as const }) },
  { weight: 2, arbitrary: fc.constant({ op: "settle" as const }) },
  { weight: 1, arbitrary: fc.constant({ op: "hide" as const }) },
  { weight: 1, arbitrary: fc.constant({ op: "show" as const }) },
);

function run(steps: Step[]) {
  out = { spans: [] };
  setVisibility("visible");
  stubTiming();
  const stop = startInp(ctx, true, true);
  const lastPaint = new Map<number, number>();
  const lastStart = new Map<number, number>();
  let longest = 0;
  let hidden = false;
  try {
    for (const step of steps) {
      const firstHide = step.op === "hide" && !hidden;
      if (step.op === "batch") {
        const entries = step.entries.flatMap(({ id, paint, duration }) => {
          const startTime = paint - duration;
          if (paint < (lastPaint.get(id) ?? 0) || startTime < (lastStart.get(id) ?? 0)) return [];
          lastPaint.set(id, paint);
          lastStart.set(id, startTime);
          longest = Math.max(longest, duration);
          return [
            {
              entryType: "event",
              name: "keydown",
              interactionId: id,
              target: null,
              startTime,
              duration,
              processingStart: startTime + 10,
              processingEnd: startTime + Math.round(duration * 0.6),
            },
          ];
        });
        observers.get("event")?.({ getEntries: () => entries });
      } else if (step.op === "idle") {
        vi.advanceTimersByTime(0);
      } else if (step.op === "settle") {
        vi.advanceTimersByTime(1_000);
      } else if (step.op === "hide") {
        setVisibility("hidden");
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
        hidden = true;
      } else {
        setVisibility("visible");
      }

      const longestIsInp = !firstHide || !longest || out.inp?.value === longest;
      expect(longestIsInp, `the INP is the longest interaction, ${longest} ms`).toBe(true);
      const paints = out.spans.map((s) => s.paint);
      expect(new Set(paints).size, "one span per paint").toBe(paints.length);
      const ids = out.spans.map((s) => s.id);
      expect(new Set(ids).size, "one span per interaction").toBe(ids.length);
      for (const s of out.spans) expect(s.latency, "each span is slow").toBeGreaterThanOrEqual(200);
      const { inp } = out;
      const joined = !inp || (inp.value as number) < 200 || ids.includes(inp.id as number);
      expect(joined, `the INP joins to a span: ${JSON.stringify(out)}`).toBe(true);
    }
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("keeps one span per paint and joins the INP to a span", () => {
  fc.assert(
    fc.property(fc.array(stepArb, { maxLength: 16, size: "max" }), (steps) => run(steps)),
    { numRuns: 5_000 },
  );
});

// The cases that the model found. First: two keys of one burst share the span of their
// paint. The second key is held for more than a second, its keyup ends on a
// later paint, and it becomes the INP. The vital names the span that counted it.
it("joins the INP to the span that counted it after a later paint", () => {
  run([
    {
      op: "batch",
      entries: [
        { id: 7, paint: 1100, duration: 250 },
        { id: 21, paint: 1100, duration: 250 },
      ],
    },
    { op: "idle" },
    { op: "settle" },
    { op: "batch", entries: [{ id: 21, paint: 1200, duration: 300 }] },
    { op: "idle" },
    { op: "hide" },
  ]);
  expect(out.spans.map((s) => s.id)).toEqual([7]);
  expect(out.inp).toEqual({ id: 7, value: 300 });
});

// Second: the page becomes hidden after the observer gave a batch and before
// the idle period. The INP record includes that batch.
it("includes the entries that wait for the idle period in the INP", () => {
  run([{ op: "batch", entries: [{ id: 7, paint: 1000, duration: 250 }] }, { op: "hide" }]);
  expect(out.spans.map((s) => s.id)).toEqual([7]);
  expect(out.inp).toEqual({ id: 7, value: 250 });
});

// The paint that a later entry moves the interaction to has a span of another
// interaction. The vital still names the span that counted its interaction.
it("joins the INP to its own span when a later paint has another span", () => {
  run([
    { op: "batch", entries: [{ id: 7, paint: 1100, duration: 250 }] },
    { op: "idle" },
    { op: "settle" },
    { op: "batch", entries: [{ id: 14, paint: 1200, duration: 300 }] },
    { op: "idle" },
    { op: "settle" },
    { op: "batch", entries: [{ id: 7, paint: 1200, duration: 350 }] },
    { op: "idle" },
    { op: "hide" },
  ]);
  expect(out.spans.map((s) => s.id)).toEqual([7, 14]);
  expect(out.inp).toEqual({ id: 7, value: 350 });
});
