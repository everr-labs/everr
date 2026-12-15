import { definePlugin } from "nitro";
import { startServerTelemetry } from "../src/telemetry/server";

export default definePlugin((nitroApp) => {
  const sdk = startServerTelemetry();
  // Nitro calls `close` on SIGTERM: flush what is still batched.
  if (sdk) nitroApp.hooks?.hook("close", () => sdk.shutdown());
});
