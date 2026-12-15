import { createContext, useContext } from "react";
import type { ConsentDecision } from "#app/telemetry/consent.ts";

// Kept apart from consent-gate.tsx so that reading consent does not import the
// browser SDK and the session recorder, which self-hosted builds never ship.
export interface ConsentState {
  consent: ConsentDecision | undefined;
  decide: (next: ConsentDecision) => void;
}

export const ConsentContext = createContext<ConsentState | null>(null);

/**
 * The visitor's analytics consent. Without a `ConsentGate` above, the
 * application collects no analytics and there is nothing to set.
 */
export function useConsent() {
  return useContext(ConsentContext);
}
