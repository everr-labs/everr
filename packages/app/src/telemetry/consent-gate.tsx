import { setAnonymized } from "@everr/otel-web";
import { recorder } from "@everr/otel-web/recording";
import { ConsentBanner } from "@everr/ui/components/consent-banner";
import { ConsentSettingsDialog } from "@everr/ui/components/consent-settings-dialog";
import { useState } from "react";
import type { ConsentGateProps } from "#app/composition/analytics.ts";
import { CONSENT_COOKIE, type ConsentDecision } from "#app/telemetry/consent.ts";
import { ConsentContext } from "#app/telemetry/consent-context.ts";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

function storeConsent(decision: ConsentDecision): void {
  // Safari and Firefox do not have the Cookie Store API, which the lint rule
  // gives as an alternative. A synchronous write of a first-party cookie is
  // correct here.
  document.cookie = `${CONSENT_COOKIE}=${decision}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
}

/**
 * Cloud supplies this component through `@composition/analytics`, and
 * `__root.tsx` shows it one time, at the root. The `initialConsent` property
 * comes from the cookie that the SSR code reads. Thus the markup from the
 * server already has the correct state, and the banner does not change after
 * the hydration.
 *
 * A decision changes the current WebSDK, and the page does not reload. When the
 * user gives consent, the code calls `setAnonymized(false)` of the SDK. Then
 * the current client uses permanent ids, the current session continues, and
 * the session recording resumes. When the user removes the consent, the code
 * calls `setAnonymized(true)`, which deletes the stored ids and starts a new
 * session, and pauses the recording. Cloud's browser telemetry module only
 * selects the initial mode from the cookie.
 */
export function ConsentGate({ initialConsent, children }: ConsentGateProps) {
  const [consent, setConsent] = useState(initialConsent);
  const [dismissed, setDismissed] = useState(initialConsent !== undefined);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // This is the only choice that the dialog controls, because the Essential
  // category is always on. The initial value comes from the current condition of
  // the SDK. Thus the dialog shows the true condition when the user opens it
  // again, and it does not show "no decision".
  const [analyticsDraft, setAnalyticsDraft] = useState<boolean | null>(null);
  const analyticsEnabled = analyticsDraft ?? consent === "granted";

  const decide = (next: ConsentDecision) => {
    storeConsent(next);
    setSettingsOpen(false);
    setDismissed(true);
    setAnalyticsDraft(null);
    setConsent(next);
    setAnonymized(next !== "granted");
    if (next === "granted") recorder.resume();
    else recorder.pause();
  };

  return (
    <ConsentContext.Provider value={{ consent, decide }}>
      {children}
      <ConsentBanner
        open={!dismissed && !settingsOpen}
        onAcceptAll={() => decide("granted")}
        onDeny={() => decide("denied")}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <ConsentSettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          // A close without a decision, for example with Escape, discards the
          // draft. Thus the switch shows the active consent at the next open.
          if (!open) setAnalyticsDraft(null);
        }}
        analyticsEnabled={analyticsEnabled}
        onAnalyticsChange={setAnalyticsDraft}
        onSave={() => decide(analyticsEnabled ? "granted" : "denied")}
      />
    </ConsentContext.Provider>
  );
}
