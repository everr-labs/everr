import { AccountSettings } from "@everr/app/account-settings";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

const captureError = vi.hoisted(() => vi.fn());
// The real module starts the browser SDK, which would send telemetry from the test.
vi.mock("../browser-telemetry", () => ({ captureError }));
vi.mock("@everr/app/identity/client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}));

import { analytics } from "./analytics";

it("asks Cloud visitors for analytics consent and offers it again on Profile", async () => {
  const { ConsentGate } = analytics;
  if (!ConsentGate) throw new Error("Cloud supplies no consent gate");
  render(
    <ConsentGate initialConsent={undefined}>
      <AccountSettings>{null}</AccountSettings>
    </ConsentGate>,
  );
  expect(await screen.findByText("We use analytics")).toBeVisible();
  expect(screen.getByText("Privacy preferences")).toBeVisible();
});

it("reports router errors through the browser SDK", () => {
  const error = new Error("route failed");
  analytics.captureError?.(error);
  expect(captureError).toHaveBeenCalledWith(error);
});
