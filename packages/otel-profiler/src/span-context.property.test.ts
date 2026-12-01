import { EventEmitter } from "node:events";
import { time } from "@datadog/pprof";
import { context, INVALID_SPAN_CONTEXT, ROOT_CONTEXT, trace } from "@opentelemetry/api";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import fc from "fast-check";
import { afterAll, beforeAll, describe, it } from "vite-plus/test";
import { ProfilingContextManager, ProfilingSpanProcessor, sampleLabels } from "./span-context.js";

const tracer = new BasicTracerProvider({
  spanProcessors: [new ProfilingSpanProcessor()],
}).getTracer("test");

/**
 * One step of a generated async program. Steps with a body run it under a new
 * context, or across an async boundary that has to carry the current one.
 */
type Step =
  | { kind: "check" }
  | { kind: "tick" }
  | { kind: "span"; body: Step[] }
  | { kind: "detachedSpan"; body: Step[] }
  | { kind: "enter"; target: "same" | "root" | "remote" | "invalid"; body: Step[] }
  | { kind: "timeout"; body: Step[] }
  | { kind: "microtask"; body: Step[] }
  | { kind: "all"; branches: Step[][] }
  | { kind: "bound"; body: Step[] }
  | { kind: "emitter"; body: Step[] };

const { program } = fc.letrec<{ step: Step; program: Step[] }>((tie) => {
  const body = tie("program");
  return {
    program: fc.array(tie("step"), { maxLength: 4 }),
    // At the depth limit only the first arbitrary is drawn, so programs end in checks.
    step: fc.oneof(
      { maxDepth: 5, depthIdentifier: "program" },
      fc.constant({ kind: "check" as const }),
      fc.constant({ kind: "tick" as const }),
      fc.record({ kind: fc.constant("span" as const), body }),
      fc.record({ kind: fc.constant("detachedSpan" as const), body }),
      fc.record({
        kind: fc.constant("enter" as const),
        target: fc.constantFrom(
          "same" as const,
          "root" as const,
          "remote" as const,
          "invalid" as const,
        ),
        body,
      }),
      fc.record({ kind: fc.constant("timeout" as const), body }),
      fc.record({ kind: fc.constant("microtask" as const), body }),
      fc.record({
        kind: fc.constant("all" as const),
        branches: fc.array(body, { minLength: 2, maxLength: 3 }),
      }),
      fc.record({ kind: fc.constant("bound" as const), body }),
      fc.record({ kind: fc.constant("emitter" as const), body }),
    ),
  };
});

/**
 * What the program says is active where it runs, from its lexical structure:
 * the span to link samples to, the local root whose name they carry, whether
 * the span is a local one a child inherits its root from, and whether OTel
 * holds an invalid span, which links nothing.
 */
type Expected = {
  spanId?: string;
  traceId?: string;
  root?: string;
  local: boolean;
  invalid?: boolean;
};

const NOTHING: Expected = { local: false };

let counter = 0;
const nextId = (length: number) => (++counter).toString(16).padStart(length, "0");

type Run = { scheduler: fc.Scheduler; detached: Promise<void>[] };

async function run(steps: Step[], expected: Expected, at: string, ctx: Run): Promise<void> {
  check(expected, at);
  for (const [index, step] of steps.entries()) {
    const where = `${at}/${index}:${step.kind}`;
    await runStep(step, expected, where, ctx);
    // Whatever the step entered must be gone once it returns.
    check(expected, `${where} (after)`);
  }
}

async function runStep(step: Step, expected: Expected, at: string, ctx: Run): Promise<void> {
  switch (step.kind) {
    case "check":
      return;
    case "tick":
      await ctx.scheduler.schedule(Promise.resolve());
      return;
    case "span":
      await runSpan(step.body, expected, at, ctx);
      return;
    case "detachedSpan": {
      const detached = runSpan(step.body, expected, at, ctx);
      // Handled now, so a failure waits for runProgram to join it instead of
      // surfacing as an unhandled rejection.
      detached.catch(() => {});
      ctx.detached.push(detached);
      return;
    }
    case "enter": {
      const [entered, inner] = enter(step.target, expected);
      await context.with(entered, () => run(step.body, inner, at, ctx));
      return;
    }
    case "timeout":
      await runFrom((callback) => setTimeout(callback), step.body, expected, at, ctx);
      return;
    case "microtask":
      await runFrom(queueMicrotask, step.body, expected, at, ctx);
      return;
    case "all":
      await settleAll(
        step.branches.map((branch, index) => run(branch, expected, `${at}[${index}]`, ctx)),
      );
      return;
    case "bound": {
      // Bound here, called from a context that has nothing active.
      const bound = context.bind(context.active(), () => run(step.body, expected, at, ctx));
      await context.with(ROOT_CONTEXT, bound);
      return;
    }
    case "emitter": {
      const emitter = context.bind(context.active(), new EventEmitter());
      const done = runFrom(
        (callback) => emitter.on("event", callback),
        step.body,
        expected,
        at,
        ctx,
      );
      context.with(ROOT_CONTEXT, () => emitter.emit("event"));
      await done;
      return;
    }
  }
}

/** Runs `steps` from the callback `register` hands on, and settles once they finish. */
function runFrom(
  register: (callback: () => void) => void,
  steps: Step[],
  expected: Expected,
  at: string,
  ctx: Run,
): Promise<void> {
  return new Promise((resolve, reject) => {
    register(() => {
      run(steps, expected, at, ctx).then(resolve, reject);
    });
  });
}

function runSpan(body: Step[], expected: Expected, at: string, ctx: Run): Promise<void> {
  const name = `span-${nextId(1)}`;
  return tracer.startActiveSpan(name, async (span) => {
    const { traceId, spanId } = span.spanContext();
    const root = expected.local ? expected.root : name;
    try {
      await run(body, { traceId, spanId, root, local: true }, `${at}<${name}>`, ctx);
    } finally {
      span.end();
    }
  });
}

function enter(target: "same" | "root" | "remote" | "invalid", expected: Expected) {
  const active = context.active();
  switch (target) {
    case "same":
      return [active, expected] as const;
    case "root":
      return [ROOT_CONTEXT, NOTHING] as const;
    case "remote": {
      const remote = { traceId: nextId(32), spanId: nextId(16), traceFlags: 1, isRemote: true };
      return [
        trace.setSpanContext(active, remote),
        { traceId: remote.traceId, spanId: remote.spanId, local: false },
      ] as const;
    }
    case "invalid":
      return [
        trace.setSpan(active, trace.wrapSpanContext(INVALID_SPAN_CONTEXT)),
        { local: false, invalid: true },
      ] as const;
  }
}

/** The active span and root, as OTel and as the wall profiler see them, must match the program. */
function check(expected: Expected, at: string) {
  const span = trace.getSpan(context.active())?.spanContext();
  const otel = !span
    ? "none"
    : trace.isSpanContextValid(span)
      ? `${span.traceId}:${span.spanId}`
      : "invalid";
  const want = expected.spanId ? `${expected.traceId}:${expected.spanId}` : "none";
  const wantOtel = expected.invalid ? "invalid" : want;
  if (otel !== wantOtel) throw new Error(`${at}: OTel has ${otel}, expected ${wantOtel}`);

  const held: unknown = time.getContext();
  const labels = sampleLabels({
    context: { context: (held ?? undefined) as object | undefined, timestamp: 0n },
  });
  const profiler = labels.span_id ? `${labels.trace_id}:${labels.span_id}` : "none";
  if (profiler !== want) throw new Error(`${at}: profiler has ${profiler}, expected ${want}`);

  const root = labels["everr.root_span.name"];
  if (root !== expected.root) {
    throw new Error(`${at}: profiler root is ${String(root)}, expected ${String(expected.root)}`);
  }
}

/**
 * Like `Promise.all`, but waits for every promise to settle before it rethrows
 * the first failure, so no branch keeps running into the next case.
 */
async function settleAll(promises: Promise<void>[]) {
  const failed = (await Promise.allSettled(promises)).find(
    (result) => result.status === "rejected",
  );
  if (failed) throw failed.reason;
}

async function runProgram(steps: Step[], scheduler: fc.Scheduler) {
  const ctx: Run = { scheduler, detached: [] };
  const failures: unknown[] = [];
  const main = context.with(ROOT_CONTEXT, () => run(steps, NOTHING, "", ctx));
  await scheduler.waitFor(main).catch((error: unknown) => failures.push(error));
  // Detached spans can start more detached spans; wait until none are left,
  // even after a failure, so none outlives the case.
  for (let done = 0; done < ctx.detached.length;) {
    const batch = ctx.detached.slice(done);
    done = ctx.detached.length;
    await scheduler.waitFor(settleAll(batch)).catch((error: unknown) => failures.push(error));
  }
  if (failures.length > 0) throw failures[0];
}

describe("profiler context", () => {
  beforeAll(() => {
    context.setGlobalContextManager(new ProfilingContextManager().enable());
    // Nothing is sampled here; the property reads the context a sample would get.
    time.start({ intervalMicros: 100_000, withContexts: true, useCPED: true });
  });
  afterAll(() => {
    time.stop(false);
    context.disable();
  });

  it("always names the span and local root the program has active", async () => {
    await fc.assert(fc.asyncProperty(program, fc.scheduler(), runProgram), { numRuns: 300 });
  });
});
