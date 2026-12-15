import { resolveTelemetryConfig } from "@everr/app/telemetry/config";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { resolveBrowserTelemetryConfig } from "../app/browser-telemetry-config";

afterEach(() => vi.unstubAllEnvs());

it.each([true, false])("advertises the shared collector only in development (%s)", async (dev) => {
  vi.resetModules();
  vi.stubEnv("DEV", dev);
  const { deployment } = await import("@composition/deployment");
  expect(deployment.ingestEndpoint).toBe(
    dev ? "http://localhost:4318" : "https://ingest.everr.dev/",
  );
});

it("advertises the selected development instance without changing production", async () => {
  vi.stubEnv("VITE_EVERR_PUBLIC_INGEST_URL", "https://ingest.branch.app-cloud.localhost");
  for (const dev of [true, false]) {
    vi.resetModules();
    vi.stubEnv("DEV", dev);
    const { deployment } = await import("@composition/deployment");
    expect(deployment.ingestEndpoint).toBe(
      dev ? "https://ingest.branch.app-cloud.localhost" : "https://ingest.everr.dev/",
    );
  }
});

it("uses the hosted receiver when an ingest key is configured", () => {
  expect(
    resolveTelemetryConfig({ NODE_ENV: "production", EVERR_INGEST_KEY: "secret" }, "test"),
  ).toMatchObject({
    endpoint: "https://ingest.everr.dev",
    headers: { Authorization: "Bearer secret" },
  });
  expect(resolveBrowserTelemetryConfig({ publicKey: "public" })).toEqual({
    endpoint: "https://ingest.everr.dev",
    ingestKey: "public",
  });
});

it("sends browser telemetry to an explicit endpoint instead of the hosted receiver", () => {
  expect(
    resolveBrowserTelemetryConfig({ endpoint: "https://collector.example/", publicKey: "public" }),
  ).toEqual({ endpoint: "https://collector.example/", ingestKey: "public" });
});

it("sends no browser telemetry without a key or endpoint", () => {
  expect(resolveBrowserTelemetryConfig({})).toEqual({ endpoint: undefined, ingestKey: undefined });
});
