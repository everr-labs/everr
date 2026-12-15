import { productClient } from "@composition/client";

/** A public key alone sends to Cloud's hosted ingest; an explicit endpoint wins. */
export function resolveBrowserTelemetryConfig(env: { endpoint?: string; publicKey?: string }) {
  const publicKey = env.publicKey?.trim() || undefined;
  const endpoint =
    env.endpoint?.trim() || (publicKey ? productClient.telemetryEndpoint : undefined);
  return { endpoint, ingestKey: endpoint ? publicKey : undefined };
}
