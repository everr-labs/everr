import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const serverMocks = vi.hoisted(() => ({
  url: "http://localhost/_serverFn/getLogs",
  setResponseStatus: vi.fn(),
}));

// The shared test setup stubs createMiddleware; this test drives the real one.
vi.mock("@tanstack/react-start", async (importOriginal) => importOriginal());

vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request(serverMocks.url, { method: "POST" }),
  setResponseStatus: serverMocks.setResponseStatus,
}));

import { invalidInputStatusMiddleware } from "./invalid-input-status";

// Drive the middleware the way Start does for a call to `serverFnId`.
function answerInvalidInputWith400(next: () => Promise<unknown>, serverFnId: string) {
  const server = invalidInputStatusMiddleware.options.server;
  if (!server) throw new Error("middleware has no server handler");
  return server({ next, serverFnMeta: { id: serverFnId } } as never);
}

// What Start throws when a Standard Schema validator rejects the input.
const invalidInput = () =>
  new Error(
    JSON.stringify(
      [{ code: "invalid_type", path: [], message: "Invalid input: expected object" }],
      undefined,
      2,
    ),
  );

const failWith = (error: Error) => async () => {
  throw error;
};

describe("invalidInputStatusMiddleware", () => {
  beforeEach(() => serverMocks.setResponseStatus.mockClear());

  it("answers 400 and rethrows when the requested function rejects its input", async () => {
    const error = invalidInput();

    await expect(answerInvalidInputWith400(failWith(error), "getLogs")).rejects.toBe(error);

    expect(serverMocks.setResponseStatus).toHaveBeenCalledWith(400);
  });

  it("leaves the status alone when the handler fails", async () => {
    const zodError = Object.assign(invalidInput(), { name: "ZodError" });

    await expect(answerInvalidInputWith400(failWith(zodError), "getLogs")).rejects.toBe(zodError);
    await expect(
      answerInvalidInputWith400(failWith(new Error("[unavailable]")), "getLogs"),
    ).rejects.toThrow();

    expect(serverMocks.setResponseStatus).not.toHaveBeenCalled();
  });

  it("leaves the status alone when a nested call rejects its input", async () => {
    await expect(
      answerInvalidInputWith400(failWith(invalidInput()), "getTraces"),
    ).rejects.toThrow();

    expect(serverMocks.setResponseStatus).not.toHaveBeenCalled();
  });
});
