import { Badge } from "@everr/ui/components/badge";
import { Button } from "@everr/ui/components/button";
import { Switch } from "@everr/ui/components/switch";
import type { ReactNode } from "react";

export interface ConsentSettingsFormProps {
  analyticsEnabled: boolean;
  onAnalyticsChange: (enabled: boolean) => void;
  onSave: () => void;
  /** Shown beside the Save button. */
  status?: ReactNode;
}

function ConsentRow({
  title,
  description,
  badge,
  control,
}: {
  title: string;
  description: string;
  badge?: ReactNode;
  control: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 px-3 py-3">
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2 text-sm font-medium">
          {title}
          {badge}
        </div>
        <p className="text-xs/relaxed text-muted-foreground">{description}</p>
      </div>
      <div className="pt-0.5">{control}</div>
    </div>
  );
}

export function ConsentSettingsForm({
  analyticsEnabled,
  onAnalyticsChange,
  onSave,
  status,
}: ConsentSettingsFormProps) {
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <div className="ring-foreground/10 divide-foreground/10 flex flex-col divide-y rounded-lg ring-1">
        <ConsentRow
          title="Essential"
          description="Needed for sign-in, security, and core features. They can't be turned off."
          badge={
            <Badge variant="secondary" size="md">
              Always on
            </Badge>
          }
          control={<Switch checked disabled aria-label="Essential (always on)" />}
        />
        <ConsentRow
          title="Analytics"
          description="Usage data that helps us understand how Everr is used and improve it."
          control={
            <Switch
              checked={analyticsEnabled}
              onCheckedChange={onAnalyticsChange}
              aria-label="Analytics"
            />
          }
        />
      </div>
      <div className="flex items-center justify-end gap-3">
        {status}
        <Button type="submit" size="sm">
          Save
        </Button>
      </div>
    </form>
  );
}
