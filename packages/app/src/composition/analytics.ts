import type { ComponentType, ReactNode } from "react";
import type { ConsentDecision } from "../telemetry/consent";

export interface ConsentGateProps {
  initialConsent: ConsentDecision | undefined;
  children: ReactNode;
}

export interface ApplicationAnalytics {
  /**
   * Asks for and applies the visitor's analytics consent. Applications that
   * collect no browser analytics omit it, so they show no consent banner.
   */
  ConsentGate?: ComponentType<ConsentGateProps>;
  /**
   * Reports an error the router caught in a route boundary, which the
   * browser's global error handlers never see.
   */
  captureError?: (error: unknown) => void;
}
