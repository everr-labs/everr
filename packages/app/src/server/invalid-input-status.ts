import { createMiddleware } from "@tanstack/react-start";
import { getRequest, setResponseStatus } from "@tanstack/react-start/server";

/**
 * Start serializes every error a server function throws into a 200 response,
 * so a call with invalid input looks healthy to anything reading the status.
 * The client decodes serialized responses whatever their status, so callers
 * still receive and rethrow the same error.
 */
export const invalidInputStatusMiddleware = createMiddleware({ type: "function" }).server(
  async ({ next, serverFnMeta }) => {
    try {
      return await next();
    } catch (error) {
      // A server function called in-process shares the outer request, and
      // must not decide its status.
      const requested = new URL(getRequest().url).pathname.endsWith(
        `/_serverFn/${serverFnMeta.id}`,
      );
      if (requested && isInputValidationError(error)) setResponseStatus(400);
      throw error;
    }
  },
);

/**
 * Start runs a Standard Schema validator (Zod) and throws a plain `Error`
 * whose message is the JSON-encoded issue list. A `ZodError` a handler throws
 * itself is named `ZodError`, so it stays a server fault.
 */
function isInputValidationError(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== "Error" || !error.message.startsWith("[")) {
    return false;
  }
  try {
    const [issue] = JSON.parse(error.message);
    return typeof issue?.message === "string";
  } catch {
    return false;
  }
}
