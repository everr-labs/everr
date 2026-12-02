import { createFileRoute, Link } from "@tanstack/react-router";
import { ResourceEmptyState } from "#app/components/resource-empty-state.tsx";

const ASSISTANT_RUNBOOK_PROMPT =
  "/everr-setup-resources Help me build a good first runbook based on the telemetry we have in production";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_previewable/runbooks/get-started",
)({
  staticData: {
    breadcrumb: () => [
      { label: "Runbooks", link: <Link to="/runbooks" /> },
      { label: "Get started" },
    ],
  },
  head: () => ({ meta: [{ title: "Everr - Get started" }] }),
  component: () => (
    <ResourceEmptyState
      title="No runbooks yet"
      description="Paste this into your coding assistant. It writes the YAML, applies it, and the runbook shows up here."
      assistantPrompt={ASSISTANT_RUNBOOK_PROMPT}
      docsHref="https://everr.dev/docs/quick-start/add-a-runbook"
    />
  ),
});
