import { Button } from "@everr/ui/components/button";
import {
  ConsentCategories,
  type ConsentCategoriesProps,
} from "@everr/ui/components/consent-categories";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@everr/ui/components/dialog";

/**
 * The view of each category. The "Consent Settings" button of the banner shows
 * it. Refer to `ConsentBanner`. This component only shows the view, the same as
 * the banner. The app selects the store for `analyticsEnabled`, and it applies
 * that value to the telemetry.
 *
 * There are two rows only. The Essential row is always on, and thus it is not a
 * choice. The Analytics row is the only category that controls a function of
 * this product. You can add more categories here when a different function needs
 * its own consent. A control that changes nothing is worse than no control.
 */
function ConsentSettingsDialog({
  open,
  onOpenChange,
  description = "This site uses tracking technologies. You may opt in or opt out of the use of these technologies.",
  privacyPolicyHref,
  analyticsEnabled,
  onAnalyticsChange,
  onSave,
}: Omit<ConsentCategoriesProps, "className"> & {
  onSave: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  description?: string;
  privacyPolicyHref?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Your Privacy</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <ConsentCategories
            className="rounded-lg px-3 ring-1 ring-foreground/10"
            analyticsEnabled={analyticsEnabled}
            onAnalyticsChange={onAnalyticsChange}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              Save
            </Button>
          </div>
        </form>
        {privacyPolicyHref && (
          <p className="text-muted-foreground text-xs/relaxed">
            Read how we handle your data in our{" "}
            <a
              href={privacyPolicyHref}
              className="underline underline-offset-3 hover:text-foreground"
            >
              Privacy Policy
            </a>
            .
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export { ConsentSettingsDialog };
