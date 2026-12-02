import { Badge } from "@everr/ui/components/badge";
import { Switch } from "@everr/ui/components/switch";
import { cn } from "@everr/ui/lib/utils";
import type { ReactNode } from "react";

export interface ConsentCategoriesProps {
  analyticsEnabled: boolean;
  onAnalyticsChange: (enabled: boolean) => void;
  className?: string;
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
    <div className="flex items-start justify-between gap-4 py-3">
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

/** The consent categories, one row each, for the consent dialog and account settings. */
export function ConsentCategories({
  analyticsEnabled,
  onAnalyticsChange,
  className,
}: ConsentCategoriesProps) {
  return (
    <div className={cn("divide-foreground/10 flex flex-col divide-y", className)}>
      <ConsentRow
        title="Essential"
        description="Cookies and browser storage needed for sign-in, security, and core features."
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
  );
}
