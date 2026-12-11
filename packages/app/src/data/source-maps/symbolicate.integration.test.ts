import { readFileSync } from "node:fs";
import { ProfilesRepository } from "@everr/telemetry-explorer/profiles";
import { encode } from "@jridgewell/sourcemap-codec";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";
import { type SourceMapUpload, storeSourceMap } from "./store";

const chdb = vi.hoisted(() => ({ store: undefined as MigratedChdbStore | undefined }));

vi.mock("#app/lib/clickhouse-writer.ts", () => ({
  async insertRows(
    table: string,
    rows: { organizationId: string }[],
    settings: Record<string, string> = {},
  ) {
    const values = rows.map(({ organizationId, ...row }) =>
      JSON.stringify({ ...row, tenant_id: organizationId }),
    );
    const clause = Object.entries(settings).map(([name, value]) => `${name} = '${value}'`);
    chdb.store?.run(
      `INSERT INTO app.${table} ${clause.length ? `SETTINGS ${clause.join(", ")} ` : ""}FORMAT JSONEachRow\n${values.join("\n")}`,
    );
  },
}));

const fixture = (name: string) =>
  readFileSync(new URL(`./test/fixtures/${name}`, import.meta.url), "utf8");

const MAP = fixture("index-a1b2c3.js.map");
const BUNDLE = fixture("index-a1b2c3.js");
const BUNDLE_URL = "https://app.example/assets/index-a1b2c3.js";

// Node printed this running the fixture bundle (src/main.ts renders a sensor
// with no readings, and divide throws), with the file URL replaced.
const V8_STACK = `Error: cannot average an empty list
    at n (${BUNDLE_URL}:1:32)
    at a (${BUNDLE_URL}:3:36)
    at ${BUNDLE_URL}:4:33
    at Array.map (<anonymous>)
    at t (${BUNDLE_URL}:4:10)
    at i (${BUNDLE_URL}:5:40)
    at ${BUNDLE_URL}:6:20`;

function upload(overrides: Partial<SourceMapUpload> = {}): SourceMapUpload {
  return {
    organizationId: "org-a",
    service: "web",
    bundlePath: "/assets/index-a1b2c3.js",
    version: "",
    repository: "github.com/example/web",
    revision: "4f2c9e1",
    mapDir: "apps/web/dist/assets",
    map: MAP,
    ...overrides,
  };
}

interface Frame {
  frame: number;
  fn: string;
  url: string;
  line: number;
  col: number;
  file: string;
  orig_line: number;
  orig_col: number;
  name: string;
  function: string;
  repository: string;
  revision: string;
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}

function symbolicate(stack: string, version = "", service = "web"): Frame[] {
  const out = chdb.store?.run(
    `SELECT * FROM app.symbolicate(service = ${quote(service)}, version = ${quote(version)}, stack = ${quote(stack)})`,
  );
  return out ? out.split("\n").map((line) => JSON.parse(line) as Frame) : [];
}

const original = ({ file, orig_line, orig_col, name, function: fn }: Frame) => ({
  file,
  orig_line,
  orig_col,
  name,
  function: fn,
});

/** What trace-mapping says each position resolves to, as the view's columns. */
function traceMapping(map: string, mapUrl: string, positions: [number, number][]) {
  const consumer = new TraceMap(map, mapUrl);
  const resolved = positions.map(([line, col]) => {
    const position = originalPositionFor(consumer, { line, column: col - 1 });
    return {
      file: position.source ?? "",
      orig_line: position.line ?? 0,
      orig_col: position.column === null ? 0 : position.column + 1,
      name: position.name ?? "",
    };
  });
  return resolved.map((frame, i) => ({ ...frame, function: resolved[i + 1]?.name ?? "" }));
}

function stackAt(url: string, positions: [number, number][]): string {
  return positions.map(([line, col]) => `    at f (${url}:${line}:${col})`).join("\n");
}

beforeAll(() => {
  chdb.store = openMigratedChdbStore("everr-source-maps-");
});

afterAll(() => {
  chdb.store?.close();
});

beforeEach(() => {
  chdb.store?.run("TRUNCATE TABLE app.source_maps");
  chdb.store?.run("TRUNCATE TABLE app.source_map_segments");
});

describe("app.symbolicate", () => {
  it("resolves every position of a bundle as trace-mapping does", async () => {
    await storeSourceMap(upload());
    const positions = BUNDLE.split("\n").flatMap((text, i) =>
      Array.from({ length: text.length + 1 }, (_, col): [number, number] => [i + 1, col + 1]),
    );

    const expected = traceMapping(MAP, "apps/web/dist/assets/index-a1b2c3.js.map", positions);

    expect(positions.length).toBeGreaterThan(400);
    expect(symbolicate(stackAt(BUNDLE_URL, positions)).map(original)).toEqual(expected);
  });

  it("resolves positions with no segment, or on a segment with no source, to nothing", async () => {
    // Line 1: a named segment at column 3, a source-less one at 4 and another
    // mapped one at 8. Line 2 starts mapping at column 6.
    const map = JSON.stringify({
      version: 3,
      sources: ["src/widget.ts"],
      names: ["render"],
      mappings: "AAAA,EAAEA,C,IAAI;KACC",
    });
    await storeSourceMap(upload({ map, mapDir: "" }));
    const positions = [1, 2].flatMap((line) =>
      Array.from({ length: 12 }, (_, col): [number, number] => [line, col + 1]),
    );

    const expected = traceMapping(map, "index-a1b2c3.js.map", positions);

    expect(expected.filter(({ file }) => file === "").length).toBeGreaterThan(4);
    expect(symbolicate(stackAt(BUNDLE_URL, positions)).map(original)).toEqual(expected);
  });

  it("names each frame's function after the call that invoked it", async () => {
    await storeSourceMap(upload());

    expect(
      symbolicate(V8_STACK).map(({ fn, file, orig_line, function: called }) => ({
        fn,
        at: `${file}:${orig_line}`,
        function: called,
      })),
    ).toEqual([
      { fn: "n", at: "apps/web/src/math.ts:3", function: "divide" },
      { fn: "a", at: "apps/web/src/report.ts:9", function: "averageOf" },
      { fn: "", at: "apps/web/src/report.ts:13", function: "" },
      { fn: "t", at: "apps/web/src/report.ts:13", function: "summarize" },
      { fn: "i", at: "apps/web/src/main.ts:9", function: "render" },
      { fn: "", at: "apps/web/src/main.ts:13", function: "" },
    ]);
  });

  it("reads Firefox, Safari and async Chrome frames", async () => {
    await storeSourceMap(upload());
    const firefox = `divide@${BUNDLE_URL}:1:32\naverageOf@${BUNDLE_URL}:3:36`;
    const safari = `global code@${BUNDLE_URL}:1:32\n@${BUNDLE_URL}:3:36\n[native code]`;

    const chromeAsync = `    at async ${BUNDLE_URL}:1:32\n    at async averageOf (${BUNDLE_URL}:3:36)`;

    for (const stack of [firefox, safari, chromeAsync]) {
      expect(symbolicate(stack).map(({ file, orig_line }) => `${file}:${orig_line}`)).toEqual([
        "apps/web/src/math.ts:3",
        "apps/web/src/report.ts:9",
      ]);
    }
  });

  it("leaves frames of a bundle with no map, or another service, unresolved", async () => {
    await storeSourceMap(upload());
    const stack = `    at x (https://app.example/assets/vendor-9f8e7d.js:1:10)\n${V8_STACK}`;

    expect(symbolicate(stack).map(({ file }) => file)).toEqual([
      "",
      "apps/web/src/math.ts",
      "apps/web/src/report.ts",
      "apps/web/src/report.ts",
      "apps/web/src/report.ts",
      "apps/web/src/main.ts",
      "apps/web/src/main.ts",
    ]);
    expect(symbolicate(V8_STACK, "", "admin").every(({ file }) => file === "")).toBe(true);
  });
});

describe("choosing a map for a version", () => {
  // The same map uploaded from two directories resolves to two paths, which
  // tells the uploads apart.
  const fileOf = (version: string) => symbolicate(V8_STACK, version)[0].file;

  it("prefers the exact version over an upload with no version", async () => {
    await storeSourceMap(upload({ version: "", mapDir: "unversioned/dist/assets", revision: "a" }));
    await storeSourceMap(upload({ version: "2.0.0", mapDir: "v2/dist/assets", revision: "b" }));

    expect(fileOf("2.0.0")).toBe("v2/src/math.ts");
    expect(symbolicate(V8_STACK, "2.0.0")[0].revision).toBe("b");
    expect(fileOf("3.0.0")).toBe("unversioned/src/math.ts");
    expect(fileOf("")).toBe("unversioned/src/math.ts");
  });

  it("never uses a map uploaded for another version", async () => {
    await storeSourceMap(upload({ version: "2.0.0" }));

    expect(fileOf("1.0.0")).toBe("");
    expect(fileOf("")).toBe("");
  });

  it("uses the newest upload for the same bundle and version", async () => {
    await storeSourceMap(upload({ version: "2.0.0", mapDir: "first/dist/assets" }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await storeSourceMap(upload({ version: "2.0.0", mapDir: "second/dist/assets" }));

    expect(fileOf("2.0.0")).toBe("second/src/math.ts");
  });
});

describe("storing a map", () => {
  const count = (table: string) =>
    Number(JSON.parse(chdb.store?.run(`SELECT count() AS n FROM app.${table} FINAL`) ?? "{}").n);

  it("converges when the same map is stored again", async () => {
    await storeSourceMap(upload());
    const once = {
      frames: symbolicate(V8_STACK),
      maps: count("source_maps"),
      segments: count("source_map_segments"),
    };

    await storeSourceMap(upload());

    expect({
      frames: symbolicate(V8_STACK),
      maps: count("source_maps"),
      segments: count("source_map_segments"),
    }).toEqual(once);
    expect(once.maps).toBe(1);
  });
});

describe("profile stacks with source maps", () => {
  const timeRange = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-01T01:00:00.000Z" };
  const client = {
    execute: async <T>(sql: string, params?: Record<string, unknown>) =>
      chdb.store?.query<T>(sql, params ?? {}) ?? [],
  };
  const resolving = new ProfilesRepository(client, { sourceMaps: true });
  let stackHash = 0;

  beforeEach(() => {
    chdb.store?.run("TRUNCATE TABLE app.profiles");
  });

  type ProfileFrame = { name: string; line: number; col: number };

  /** One sampled stack as otel-web sends it: leaf first, the column in the address. */
  function insertStack(frames: ProfileFrame[], { version = "", traceId = "" } = {}) {
    const row = {
      Timestamp: "2026-01-01 00:00:30",
      SampleType: "wall",
      SampleUnit: "nanoseconds",
      ServiceName: "web",
      ResourceAttributes: version ? { "service.version": version } : {},
      StackHash: ++stackHash,
      FunctionNames: frames.map(({ name }) => name),
      FileNames: frames.map(() => BUNDLE_URL),
      LineNumbers: frames.map(({ line }) => line),
      Addresses: frames.map(({ col }) => col),
      MappingFileNames: frames.map(() => ""),
      Values: [10],
      TraceId: traceId,
      SpanId: traceId ? "span-1" : "",
      tenant_id: "org-a",
      retention_days: 30,
    };
    chdb.store?.run(`INSERT INTO app.profiles FORMAT JSONEachRow\n${JSON.stringify(row)}`);
  }

  async function stacks(repo = resolving) {
    const result = await repo.stacks({
      timeRange,
      attributes: [],
      sampleType: "wall",
      sampleUnit: "nanoseconds",
    });
    return result;
  }

  // A function is reported where it is defined, at the start of its
  // parameters, as Chrome's JS Self-Profiling API reports it.
  const DEFINITIONS: ProfileFrame[] = [
    { name: "n", line: 1, col: 11 },
    { name: "o", line: 2, col: 35 },
    { name: "a", line: 3, col: 25 },
    { name: "t", line: 3, col: 77 },
    { name: "(anonymous)", line: 4, col: 14 },
    { name: "i", line: 5, col: 30 },
  ];

  it("resolves every position of a bundle to the file and line app.symbolicate gives", async () => {
    await storeSourceMap(upload());
    const positions = BUNDLE.split("\n").flatMap((text, i) =>
      Array.from({ length: text.length + 1 }, (_, col): [number, number] => [i + 1, col + 1]),
    );
    insertStack(positions.map(([line, col]) => ({ name: "f", line, col })));

    const view = symbolicate(stackAt(BUNDLE_URL, positions));
    const [stack] = (await stacks()).stacks;

    expect(view.filter(({ file }) => file === "").length).toBeGreaterThan(0);
    expect(
      stack.frames
        .slice()
        .reverse()
        .map(({ file, line }) => ({ file, line })),
    ).toEqual(
      view.map((frame) =>
        frame.file
          ? { file: frame.file, line: frame.orig_line }
          : { file: BUNDLE_URL, line: frame.line },
      ),
    );
  });

  it("names a function after the identifier the browser names it by", async () => {
    await storeSourceMap(upload());
    insertStack(DEFINITIONS);

    const [stack] = (await stacks()).stacks;

    expect(
      stack.frames
        .slice()
        .reverse()
        .map(({ name, file }) => `${name} ${file}`),
    ).toEqual([
      "divide apps/web/src/math.ts",
      "sum apps/web/src/math.ts",
      "averageOf apps/web/src/report.ts",
      "summarize apps/web/src/report.ts",
      "(anonymous) apps/web/src/report.ts",
      "render apps/web/src/main.ts",
    ]);
  });

  it("names an arrow function after the variable it is assigned to", async () => {
    // `var s=n=>r(n)+1`: `s` was arrowBare and `n` was ms. The browser
    // reports the arrow at `n`, the segment that names the parameter.
    const map = JSON.stringify({
      version: 3,
      sources: ["src/main.ts"],
      names: ["arrowBare", "ms"],
      mappings: encode([
        [
          [4, 0, 13, 13, 0],
          [6, 0, 13, 26, 1],
        ],
      ]),
    });
    await storeSourceMap(upload({ map, mapDir: "" }));
    insertStack([{ name: "s", line: 1, col: 7 }]);

    const [stack] = (await stacks()).stacks;

    expect(symbolicate(stackAt(BUNDLE_URL, [[1, 7]]))[0].name).toBe("ms");
    expect(stack.frames.map(({ name, file, line }) => ({ name, file, line }))).toEqual([
      { name: "arrowBare", file: "src/main.ts", line: 14 },
    ]);
  });

  it("merges a function that minified bundles report at different positions", async () => {
    // Two builds of the same code: each version's bundle puts divide elsewhere.
    await storeSourceMap(upload({ version: "1.0.0" }));
    const shifted = JSON.parse(MAP) as { mappings: string };
    await storeSourceMap(
      upload({
        version: "2.0.0",
        map: JSON.stringify({ ...shifted, mappings: `;${shifted.mappings}` }),
      }),
    );
    insertStack([DEFINITIONS[0]], { version: "1.0.0" });
    insertStack([{ ...DEFINITIONS[0], line: 2 }], { version: "2.0.0" });

    const result = await stacks();

    expect(
      result.stacks.map(({ frames }) => frames.map(({ name, file }) => `${name} ${file}`)),
    ).toEqual([["divide apps/web/src/math.ts"], ["divide apps/web/src/math.ts"]]);
  });

  it("picks each stack's map as app.symbolicate does", async () => {
    await storeSourceMap(upload({ version: "", mapDir: "unversioned/dist/assets", revision: "a" }));
    await storeSourceMap(upload({ version: "2.0.0", mapDir: "v2/dist/assets", revision: "b" }));
    await storeSourceMap(upload({ version: "4.0.0", mapDir: "v4/dist/assets", revision: "c" }));
    for (const version of ["2.0.0", "3.0.0", ""]) insertStack([DEFINITIONS[0]], { version });

    const result = await stacks();
    const resolved = result.stacks.map(({ frames, source }) => ({
      file: frames[0].file,
      revision: source === undefined ? undefined : result.sources?.[source].revision,
    }));

    expect(resolved).toEqual(
      expect.arrayContaining([
        { file: "v2/src/math.ts", revision: "b" },
        { file: "unversioned/src/math.ts", revision: "a" },
      ]),
    );
    expect(resolved.filter(({ file }) => file === "unversioned/src/math.ts")).toHaveLength(2);
    for (const version of ["2.0.0", "3.0.0", ""]) {
      expect(symbolicate(V8_STACK, version)[0].file).toBe(
        version === "2.0.0" ? "v2/src/math.ts" : "unversioned/src/math.ts",
      );
    }
  });

  it("links a resolved stack to the map's repository and revision", async () => {
    await storeSourceMap(
      upload({ repository: "https://github.com/example/web", revision: "4f2c9e1" }),
    );
    insertStack(DEFINITIONS);

    const result = await stacks();

    expect(result.sources).toEqual([
      { repository: "https://github.com/example/web", revision: "4f2c9e1" },
    ]);
    expect(result.stacks[0].source).toBe(0);
  });

  it("leaves every frame as the browser sent it without the option or a map", async () => {
    insertStack(DEFINITIONS);
    const unresolved = (await stacks(new ProfilesRepository(client))).stacks;

    expect(
      unresolved[0].frames.map(({ name, file, line, column }) => [name, file, line, column]),
    ).toEqual(
      DEFINITIONS.slice()
        .reverse()
        .map(({ name, line, col }) => [name, BUNDLE_URL, line, col]),
    );
    expect((await stacks()).stacks).toEqual(unresolved);

    await storeSourceMap(upload());
    expect((await stacks(new ProfilesRepository(client))).stacks).toEqual(unresolved);
  });

  it("resolves the stacks of a span's timeline and finds traces by original name", async () => {
    await storeSourceMap(upload());
    chdb.store?.run("TRUNCATE TABLE app.profiles");
    insertStack(DEFINITIONS, { traceId: "trace-1" });
    chdb.store?.run(
      "ALTER TABLE app.profiles UPDATE TimestampsUnixNano = [1767225630000000000] WHERE 1 SETTINGS mutations_sync = 1",
    );

    const timeline = await resolving.spanTimeline({
      timeRange,
      traceId: "trace-1",
      spanId: "span-1",
      sampleType: "wall",
      sampleUnit: "nanoseconds",
    });
    const traces = (name: string) =>
      resolving.exampleTraces({
        timeRange,
        attributes: [],
        sampleType: "wall",
        sampleUnit: "nanoseconds",
        functionName: name,
      });

    expect(timeline.stacks[0].frames.at(-1)?.name).toBe("divide");
    expect((await traces("divide")).map(({ traceId }) => traceId)).toEqual(["trace-1"]);
    expect(await traces("n")).toEqual([]);
  });
});
