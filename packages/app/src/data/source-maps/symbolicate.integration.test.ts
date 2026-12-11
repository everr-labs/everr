import { readFileSync } from "node:fs";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";
import { type SourceMapUpload, storeSourceMap } from "./store";

const chdb = vi.hoisted(() => ({ store: undefined as MigratedChdbStore | undefined }));

vi.mock("#app/lib/clickhouse-writer.ts", () => {
  function insert(table: string, rows: object[], settings: Record<string, string> = {}) {
    const values = rows.map((row) => JSON.stringify(row));
    const clause = Object.entries(settings).map(([name, value]) => `${name} = '${value}'`);
    chdb.store?.run(
      `INSERT INTO app.${table} ${clause.length ? `SETTINGS ${clause.join(", ")} ` : ""}FORMAT JSONEachRow\n${values.join("\n")}`,
    );
  }
  return {
    async insertRows(
      table: string,
      rows: { organizationId: string }[],
      settings?: Record<string, string>,
    ) {
      const values = rows.map(({ organizationId, ...row }) => ({
        ...row,
        tenant_id: organizationId,
      }));
      insert(table, values, settings);
    },
    async insertRowStream(
      table: string,
      organizationId: string,
      rows: Iterable<object>,
      settings?: Record<string, string>,
    ) {
      insert(
        table,
        Array.from(rows, (row) => ({ ...row, tenant_id: organizationId })),
        settings,
      );
    },
  };
});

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
