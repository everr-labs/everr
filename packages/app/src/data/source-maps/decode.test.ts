import { describe, expect, it } from "vite-plus/test";
import { decodeSourceMap, SourceMapError } from "./decode";

// One segment per source, each on its own generated line.
const map = (sources: string[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 3,
    sources,
    names: [],
    mappings: sources.map((_, i) => (i === 0 ? "AAAA" : "ACAA")).join(";"),
    ...extra,
  });

const files = (raw: string, mapDir: string) =>
  decodeSourceMap(raw, mapDir).segments.map(({ file }) => file);

describe("decodeSourceMap", () => {
  it("names each source by its path from the repository root", () => {
    expect(
      files(
        map([
          "../../src/main.ts",
          "./chunk.ts",
          "webpack://web-app/./src/app.tsx",
          "webpack:///src/legacy.js?3f2a",
          "/opt/build/src/abs.ts",
          "https://cdn.example/lib.js",
        ]),
        "apps/web/dist/assets",
      ),
    ).toEqual([
      "apps/web/src/main.ts",
      "apps/web/dist/assets/chunk.ts",
      "src/app.tsx",
      "src/legacy.js",
      "/opt/build/src/abs.ts",
      "https://cdn.example/lib.js",
    ]);
  });

  it("applies sourceRoot before the map's directory", () => {
    expect(files(map(["main.ts"], { sourceRoot: "../src/" }), "dist")).toEqual(["src/main.ts"]);
  });

  it("gives the same map from another directory another id", () => {
    const raw = map(["../src/main.ts"]);

    expect(decodeSourceMap(raw, "dist").mapId).toBe(decodeSourceMap(raw, "dist").mapId);
    expect(decodeSourceMap(raw, "dist").mapId).not.toBe(decodeSourceMap(raw, "web/dist").mapId);
  });

  it.each([
    ["an index map", JSON.stringify({ version: 3, sections: [] })],
    ["text that is not JSON", "<html>"],
    ["a version 2 map", JSON.stringify({ version: 2, sources: [], mappings: "" })],
    ["a segment past the sources", JSON.stringify({ version: 3, sources: [], mappings: "AAAA" })],
  ])("rejects %s", (_, raw) => {
    expect(() => decodeSourceMap(raw, "")).toThrow(SourceMapError);
  });
});
