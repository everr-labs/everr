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
        expect.objectContaining({
          options: expect.objectContaining({ type: "function", server: expect.any(Function) }),
        }),
      ],
    });

    const { getRouter } = await import("#app/router.tsx");
    startMocks.createRequestTelemetryMiddleware.mock.calls[0]?.[0]?.router();
    expect(getRouter).toHaveBeenCalled();
  });
});
