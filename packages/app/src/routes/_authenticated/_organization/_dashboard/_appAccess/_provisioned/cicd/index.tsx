import { useTimeRange } from "@everr/telemetry-explorer/shell";
import { createFileRoute } from "@tanstack/react-router";
import { CiHeader } from "#app/components/ci/ci-header.tsx";
import { CiLevel, CiLevelSearchSchema } from "#app/components/ci/ci-level.tsx";
import { CiStatsTable } from "#app/components/ci/ci-stats-tables.tsx";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/",
)({
  validateSearch: CiLevelSearchSchema,
  component: CiCdPage,
});

/**
 * All of CI: its numbers, what needs attention, and every workflow. Each
 * workflow opens the same view for itself, and each of its jobs again.
 */
function CiCdPage() {
  const { timeRange } = useTimeRange();
  const { sort } = Route.useSearch();
  return (
    <CiLevel
      header={<CiHeader title="CI/CD" />}
      scope={{ timeRange }}
      tabs={["workflows"]}
      tab="workflows"
    >
      <CiStatsTable scope={{ timeRange }} sort={sort} />
    </CiLevel>
  );
}
