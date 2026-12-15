/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Public (origin-bound, ingest-only) `ek_` key used to send browser
   * telemetry to Everr. Safe to ship in the client bundle. Read only by Cloud
   * builds, whose analytics adapter starts the browser SDK.
   */
  readonly VITE_EVERR_PUBLIC_INGEST_KEY?: string;
  /**
   * OTLP endpoint for browser telemetry, read only by Cloud builds. Without
   * it, a key sends to hosted ingest; development uses the local collector.
   */
  readonly VITE_EVERR_INGEST_ENDPOINT?: string;
  /**
   * Build version: the browser local cache key, and the browser telemetry
   * `service.version` in Cloud. The image build sets it.
   */
  readonly VITE_SERVICE_VERSION?: string;
}
