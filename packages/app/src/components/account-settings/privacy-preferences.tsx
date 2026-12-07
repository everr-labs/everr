import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@everr/ui/components/card";
import { ConsentCategories } from "@everr/ui/components/consent-categories";
import type { ConsentState } from "#app/telemetry/consent-context.ts";

export function PrivacyPreferences({ consent, decide }: ConsentState) {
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
