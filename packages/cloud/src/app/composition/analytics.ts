import type { ApplicationAnalytics } from "@everr/app/composition";
import { ConsentGate } from "@everr/app/telemetry/consent-gate";
// Importing this module also starts the browser SDK.
import { captureError } from "../browser-telemetry";

export const analytics: ApplicationAnalytics = { ConsentGate, captureError };
