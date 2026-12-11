import type {} from "../../dom.js";
import type { SpanTiming } from "../../pipeline/emitter.js";
import { randomHex } from "../../state/session.js";

type Sample = {
  stackIndex: number;
  linkIndex: number;
  values: number[];
  timestampsUnixNano: string[];
};

/**
 * Encodes the samples of `traces` that fall inside a span window as one OTLP
 * wall profile and its dictionary. Each sample links to the shortest window that
 * contains it, so a span inside a longer span keeps its own samples. A sample
 * outside every window is dropped, and a sample without a stack is non-JS time:
 * it becomes the one-frame stack `(program)`.
 *
 * A frame keeps its 1-based column in `Location.address` as well as in
 * `Line.column`, because the ClickHouse exporter stores the address and drops
 * the column. A minified bundle has its code on one line, and the column is
 * then the only position that a source map can resolve.
 *
 * Index 0 of each table is the empty entry, as OTLP requires. One OTLP sample
 * holds all the timestamps of one stack and one link, with one value for each
 * timestamp: the time until the next sample of its trace, at most one period.
 * Chromium samples faster than the period for a moment around some events, and
 * a fixed period would count that time several times. A trace sample at or before the last one already read is
 * the overlap of two profilers, and it is skipped.
 */
export function encodeProfile(
  windows: SpanTiming[],
  traces: ProfilerTrace[],
  interval: number,
): [profile: object, dictionary: object] | undefined {
  const strings = [""];
  const functions: object[] = [{}];
  const locations: object[] = [{}];
  const stacks: object[] = [{}];
  const indexes = new Map<string, number>();
  const intern = (table: unknown[], key: string, make: () => unknown): number => {
    let index = indexes.get(key);
    if (index === undefined) indexes.set(key, (index = table.push(make()) - 1));
    return index;
  };
  const str = (value: string) => (value ? intern(strings, `s${value}`, () => value) : 0);
  const location = (name: string, file: string, line = 0, column = 0) =>
    intern(locations, `l${name}\0${file}\0${line}\0${column}`, () => ({
      address: column,
      lines: [
        {
          functionIndex: intern(functions, `f${name}\0${file}`, () => ({
            nameStrindex: str(name),
            filenameStrindex: str(file),
          })),
          line,
          column,
        },
      ],
    }));
  // OTLP lists a stack leaf first, the same as the walk from a sample to its root.
  const stack = (locationIndices: number[]) =>
    intern(stacks, `k${locationIndices.join()}`, () => ({ locationIndices }));

  const wall = { typeStrindex: str("wall"), unitStrindex: str("nanoseconds") };
  const period = interval * 1e6;
  const samples = new Map<string, Sample>();
  let last = -Infinity;
  for (const trace of traces) {
    // The OTLP stack of each trace stack id. An index is never 0, the empty entry.
    const resolved: number[] = [];
    const walk = (stackId: number) => {
      const ids: number[] = [];
      for (let id: number | undefined = stackId; id !== undefined; id = trace.stacks[id].parentId) {
        const { name, resourceId, line, column } = trace.frames[trace.stacks[id].frameId];
        const file = resourceId === undefined ? "" : trace.resources[resourceId];
        ids.push(location(name || "(anonymous)", file, line, column));
      }
      return stack(ids);
    };
    for (const [i, { timestamp, stackId }] of trace.samples.entries()) {
      if (timestamp <= last) continue;
      last = timestamp;
      const time = performance.timeOrigin + timestamp;
      let linkIndex = 0;
      let shortest = Infinity;
      windows.forEach(({ startTime, endTime }, i) => {
        if (time >= startTime && time <= endTime && endTime - startTime < shortest) {
          shortest = endTime - startTime;
          linkIndex = i + 1;
        }
      });
      if (!linkIndex) continue;
      const stackIndex =
        stackId === undefined
          ? stack([location("(program)", "")])
          : (resolved[stackId] ||= walk(stackId));
      const key = `${stackIndex}:${linkIndex}`;
      let sample = samples.get(key);
      if (!sample) {
        sample = { stackIndex, linkIndex, values: [], timestampsUnixNano: [] };
        samples.set(key, sample);
      }
      const next = trace.samples[i + 1]?.timestamp;
      sample.values.push(
        next === undefined ? period : Math.min(Math.round((next - timestamp) * 1e6), period),
      );
      // Microseconds stay below 2^53. Nanoseconds do not, and thus a string.
      sample.timestampsUnixNano.push(`${Math.round(time * 1000)}000`);
    }
  }
  if (!samples.size) return;

  const start = Math.min(...windows.map((w) => w.startTime));
  const end = Math.max(...windows.map((w) => w.endTime));
  return [
    {
      sampleType: wall,
      periodType: wall,
      period,
      timeUnixNano: `${start}000000`,
      durationNano: (end - start) * 1e6,
      profileId: randomHex(16),
      samples: [...samples.values()],
    },
    {
      mappingTable: [{}],
      locationTable: locations,
      functionTable: functions,
      linkTable: [{}, ...windows.map(({ traceId, spanId }) => ({ traceId, spanId }))],
      stringTable: strings,
      attributeTable: [{}],
      stackTable: stacks,
    },
  ];
}
