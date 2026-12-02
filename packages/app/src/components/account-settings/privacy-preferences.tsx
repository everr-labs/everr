import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@everr/ui/components/card";
import { ConsentSettingsForm } from "@everr/ui/components/consent-settings-form";
import { Check } from "lucide-react";
import { useState } from "react";
import { useConsent } from "#app/telemetry/consent-gate.tsx";

export function PrivacyPreferences() {
  const { consent, decide } = useConsent();
  const [draft, setDraft] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(false);
  const analyticsEnabled = draft ?? consent === "granted";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Privacy preferences</CardTitle>
        <CardDescription>
          Choose which data Everr may collect in this browser. You can change this at any time.
        </CardDescription>
      </CardHeader>
      <CardContent className="max-w-xl">
        <ConsentSettingsForm
          analyticsEnabled={analyticsEnabled}
          onAnalyticsChange={(enabled) => {
            setDraft(enabled);
            setSaved(false);
          }}
          onSave={() => {
            decide(analyticsEnabled ? "granted" : "denied");
            setDraft(null);
            setSaved(true);
          }}
          status={
            <output className="flex items-center gap-1 text-xs text-muted-foreground">
              {saved ? (
                <>
                  <Check aria-hidden className="size-3.5 text-success" />
                  Privacy preferences saved.
                </>
              ) : null}
            </output>
          }
        />
      </CardContent>
    </Card>
  );
}
