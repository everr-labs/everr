import type * as ApiTypes from "@opentelemetry/api";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const telemetryMocks = vi.hoisted(() => {
  const span = {
    end: vi.fn(),
    setAttribute: vi.fn(),
  };

  return {
    captureError: vi.fn(),
    startActiveSpan: vi.fn(
      async (
        _name: string,
        _options: unknown,
        run: (span: { end: () => void; setAttribute: () => void }) => Promise<unknown>,
      ) => run(span),
    ),
    span,
  };
});

vi.mock("@everr/otel-errors", () => ({
  captureError: telemetryMocks.captureError,
}));

vi.mock("@opentelemetry/api", async (importOriginal) => ({
  ...(await importOriginal<typeof ApiTypes>()),
  trace: {
    getTracer: () => ({ startActiveSpan: telemetryMocks.startActiveSpan }),
  },
}));

import { runWithServerFunctionName } from "./server-fn-name.js";
import { instrumentServerFunction } from "./server-fn-runtime.js";

// What Start throws when a Standard Schema validator rejects the input.
const invalidInputError = () =>
  new Error(
    JSON.stringify(
      [
        {
          code: "invalid_type",
          expected: "object",
          path: [],
          message: "Invalid input: expected object, received undefined",
        },
      ],
      undefined,
      2,
    ),
  );

const meta = (name: string) => ({ filename: "src/data/logs.ts", id: name, name });

// Run a call the way an HTTP request to /_serverFn/<id> does: inside the
// transport wrapper's holder.
function callOverHttp(run: () => unknown, setResponseStatus: (status: number) => void) {
  return runWithServerFunctionName({}, () =>
    instrumentServerFunction(run, {
      tracer,
      request: new Request("http://localhost/_serverFn/getLogs"),
      serverFnMeta: meta("getLogs"),
      setResponseStatus,
    }),
  );
}

const tracer = {
  startActiveSpan: telemetryMocks.startActiveSpan,
} as unknown as ApiTypes.Tracer;

describe("instrumentServerFunction", () => {
  beforeEach(() => {
    telemetryMocks.captureError.mockClear();
    telemetryMocks.startActiveSpan.mockClear();
    telemetryMocks.span.end.mockClear();
    telemetryMocks.span.setAttribute.mockClear();
  });

  it("records unexpected errors before TanStack serializes them into serverFn responses", async () => {
    const error = new Error("database unavailable");

    await expect(
      instrumentServerFunction(
        () => {
          throw error;
        },
        {
          tracer,
          request: new Request("http://localhost/_serverFn/c4d3d0c28997f144965eeaca"),
          serverFnMeta: {
            filename: "src/lib/auth.server.ts",
            id: "c4d3d0c28997f144965eeaca",
            name: "getActiveOrganization",
          },
        },
      ),
    ).rejects.toThrow("database unavailable");

    expect(telemetryMocks.captureError).toHaveBeenCalledWith(error, {
      "everr.error.source": "server_fn",
      "everr.server_function.name": "getActiveOrganization",
      "everr.server_function.transport": "http",
    });
    expect(telemetryMocks.startActiveSpan).toHaveBeenCalledWith(
      "serverFn getActiveOrganization",
      {
        attributes: {
          "everr.server_function.name": "getActiveOrganization",
          "everr.server_function.transport": "http",
        },
        kind: 0,
      },
      expect.any(Function),
    );
    expect(telemetryMocks.span.end).toHaveBeenCalledOnce();
  });

  it("does not record errors the isExpectedError predicate accepts", async () => {
    const message = "Unauthenticated";

    await expect(
      instrumentServerFunction(
        () => {
          throw new Error(message);
        },
        {
          tracer,
          request: new Request("http://localhost/_serverFn/c4d3d0c28997f144965eeaca"),
          serverFnMeta: {
            filename: "src/lib/auth.server.ts",
            id: "c4d3d0c28997f144965eeaca",
            name: "getActiveOrganization",
          },
          isExpectedError: (error) => (error as Error).message === message,
        },
      ),
    ).rejects.toThrow(message);

    expect(telemetryMocks.captureError).not.toHaveBeenCalled();
    expect(telemetryMocks.span.end).toHaveBeenCalledOnce();
  });

  it("names the span after the function", async () => {
    await instrumentServerFunction(() => "ok", {
      tracer,
      request: new Request(
        "http://localhost/_serverFn/eyJmaWxlIjoiL3NyYy9yb3V0ZXMvX19yb290LnRzeD90c3Mtc2VydmVyZm4tc3BsaXQiLCJleHBvcnQiOiJnZXRTZXNzaW9uX2NyZWF0ZVNlcnZlckZuX2hhbmRsZXIifQ",
      ),
      serverFnMeta: {
        filename: "src/routes/__root.tsx",
        id: "eyJmaWxlIjoiL3NyYy9yb3V0ZXMvX19yb290LnRzeD90c3Mtc2VydmVyZm4tc3BsaXQiLCJleHBvcnQiOiJnZXRTZXNzaW9uX2NyZWF0ZVNlcnZlckZuX2hhbmRsZXIifQ",
        name: "getSession",
      },
    });

    expect(telemetryMocks.startActiveSpan).toHaveBeenCalledWith(
      "serverFn getSession",
      {
        attributes: {
          "everr.server_function.name": "getSession",
          "everr.server_function.transport": "http",
        },
        kind: 0,
      },
      expect.any(Function),
    );
  });

  it("answers 400 when the request's input fails validation", async () => {
    const setResponseStatus = vi.fn();

    await expect(
      callOverHttp(() => {
        throw invalidInputError();
      }, setResponseStatus),
    ).rejects.toThrow("invalid_type");

    expect(setResponseStatus).toHaveBeenCalledWith(400);
  });

  it("leaves the status alone when the handler itself fails", async () => {
    const setResponseStatus = vi.fn();
    const zodError = Object.assign(invalidInputError(), { name: "ZodError" });

    await expect(
      callOverHttp(() => {
        throw zodError;
      }, setResponseStatus),
    ).rejects.toBe(zodError);
    await expect(
      callOverHttp(() => {
        throw new Error("[database unavailable]");
      }, setResponseStatus),
    ).rejects.toThrow();

    expect(setResponseStatus).not.toHaveBeenCalled();
  });

  it("leaves the status alone when a nested call fails validation", async () => {
    const setResponseStatus = vi.fn();

    await callOverHttp(async () => {
      await instrumentServerFunction(
        () => {
          throw invalidInputError();
        },
        {
          tracer,
          request: new Request("http://localhost/_serverFn/getLogs"),
          serverFnMeta: meta("getTraces"),
          setResponseStatus,
        },
      ).catch(() => {});
      return "recovered";
    }, setResponseStatus);

    expect(setResponseStatus).not.toHaveBeenCalled();
  });
});
