import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@everr/ui/components/card";
import { ConsentCategories } from "@everr/ui/components/consent-categories";
import { useConsent } from "#app/telemetry/consent-gate.tsx";

export function PrivacyPreferences() {
  const { consent, decide } = useConsent();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Privacy preferences</CardTitle>
        <CardDescription>Choose which data Everr may collect in this browser.</CardDescription>
      </CardHeader>
      <CardContent>
        <ConsentCategories
          analyticsEnabled={consent === "granted"}
          onAnalyticsChange={(enabled) => decide(enabled ? "granted" : "denied")}
        />
      </CardContent>
    </Card>
  );
}
