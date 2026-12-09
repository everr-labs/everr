import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Bridges the server-function middleware back to the transport wrapper: the
 * wrapper only sees the opaque `/_serverFn/<id>` path, while the middleware
 * holds the function's name. The wrapper runs the handler inside a mutable
 * holder, the middleware fills it, and the wrapper reads it after the
 * response to rename its span and the `x-everr-route` echo to
 * `/_serverFn/{name}`.
 *
 * App-owned AsyncLocalStorage rather than the OTel context: the OTel context
 * manager is only registered once the NodeSDK boots, and this bridge must not
 * depend on that ordering.
 */
export type ServerFunctionName = { name?: string };

const storage = new AsyncLocalStorage<ServerFunctionName>();

export function runWithServerFunctionName<T>(holder: ServerFunctionName, run: () => T): T {
  return storage.run(holder, run);
}

/**
 * Records the name and reports whether this call is the one the request
 * invoked. Only the first call claims the holder: a server function the
 * handler calls in-process runs inside the same request and must neither
 * rename it nor decide its response status.
 */
export function recordServerFunctionName(name: string): boolean {
  const holder = storage.getStore();
  if (!holder || holder.name !== undefined) return false;
  holder.name = name;
  return true;
}
