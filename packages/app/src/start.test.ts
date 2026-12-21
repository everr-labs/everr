import type * as ReactStartTypes from "@tanstack/react-start";
import { describe, expect, it, vi } from "vite-plus/test";

const startMocks = vi.hoisted(() => ({
  createStart: vi.fn((factory: () => unknown) => factory()),
  requestMiddleware: { name: "request-telemetry" },
  functionMiddleware: { name: "server-fn-telemetry" },
  createRequestTelemetryMiddleware: vi.fn(),
  createServerFnTelemetryMiddleware: vi.fn(),
}));

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactStartTypes>()),
  createStart: startMocks.createStart,
}));

vi.mock("@everr/tanstack-start-otel", () => ({
  createRequestTelemetryMiddleware: startMocks.createRequestTelemetryMiddleware.mockReturnValue(
    startMocks.requestMiddleware,
  ),
  createServerFnTelemetryMiddleware: startMocks.createServerFnTelemetryMiddleware.mockReturnValue(
    startMocks.functionMiddleware,
  ),
}));

// The real module pulls the whole generated route tree into this test.
vi.mock("#app/router.tsx", () => ({ getRouter: vi.fn() }));

type StartOptions = {
  requestMiddleware: { options: { server: (ctx: unknown) => unknown } }[];
};

describe("startInstance", () => {
  it("registers the telemetry request and server function middleware", async () => {
    const { startInstance } = await import("./start");

    expect(startInstance).toEqual({
      defaultSsr: false,
      requestMiddleware: [
        expect.objectContaining({
          options: expect.objectContaining({ type: "request", server: expect.any(Function) }),
        }),
        expect.objectContaining({
          options: expect.objectContaining({ type: "request", server: expect.any(Function) }),
        }),
        expect.objectContaining({
          options: expect.objectContaining({
            type: "request",
            server: expect.any(Function),
          }),
        }),
        startMocks.requestMiddleware,
      ],
      functionMiddleware: [
        expect.objectContaining({
          options: expect.objectContaining({ type: "function", client: expect.any(Function) }),
        }),
        startMocks.functionMiddleware,
      ],
    });

    const { getRouter } = await import("#app/router.tsx");
    startMocks.createRequestTelemetryMiddleware.mock.calls[0]?.[0]?.router();
    expect(getRouter).toHaveBeenCalled();
  });

  describe("CSRF protection", () => {
    async function runCsrf(handlerType: string, headers: Record<string, string>) {
      await import("./start");
      const options = startMocks.createStart.mock.results[0]?.value as StartOptions;
      const [csrf] = options.requestMiddleware;
      const next = vi.fn(() => "passed");
      const result = await csrf?.options.server({
        handlerType,
        request: new Request("https://app.everr.dev/_serverFn/abc", { method: "POST", headers }),
        next,
      });
      return { result, next };
    }

    it("lets same-origin server function calls through", async () => {
      const { result } = await runCsrf("serverFn", { "sec-fetch-site": "same-origin" });
      expect(result).toBe("passed");
    });

    it("rejects cross-site server function calls", async () => {
      const { result, next } = await runCsrf("serverFn", { "sec-fetch-site": "cross-site" });
      expect(next).not.toHaveBeenCalled();
      expect((result as Response).status).toBe(403);
    });

    it("rejects server function calls from another origin when Sec-Fetch-Site is missing", async () => {
      const { result } = await runCsrf("serverFn", { origin: "https://evil.example" });
      expect((result as Response).status).toBe(403);
    });

    it("leaves non server function requests alone", async () => {
      const { result } = await runCsrf("router", { "sec-fetch-site": "cross-site" });
      expect(result).toBe("passed");
    });
  });
});
