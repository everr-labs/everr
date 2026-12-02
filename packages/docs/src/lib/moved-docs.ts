// Docs pages that moved when the docs were split into sections, old path to new. The app,
// self-hosted installs on older versions, and links elsewhere still point at the old ones
export const MOVED_DOCS: Record<string, string> = {
  "/docs/learn/install": "/docs/quick-start/installation",
  "/docs/learn/instrument-your-app": "/docs/quick-start/instrument-your-app",
  "/docs/learn/production-telemetry": "/docs/quick-start/send-production-telemetry",
  "/docs/learn/first-dashboard": "/docs/quick-start/build-your-first-dashboard",
  "/docs/learn/first-alert": "/docs/quick-start/create-your-first-alert",
  "/docs/learn/add-a-runbook": "/docs/quick-start/add-a-runbook",
  "/docs/concepts/how-alerts-work": "/docs/alerts/how-alerts-work",
  "/docs/concepts/how-ci-cost-is-estimated": "/docs/ci-insights/how-ci-cost-is-estimated",
  "/docs/concepts/observability-as-code": "/docs/resources-as-code/observability-as-code",
  "/docs/concepts/whats-opentelemetry": "/docs/whats-opentelemetry",
  "/docs/guides/browser-telemetry": "/docs/integrations/browser-telemetry",
  "/docs/guides/cost-analysis": "/docs/ci-insights/cost-analysis",
  "/docs/guides/debug-ci": "/docs/ci-insights/debug-your-ci",
  "/docs/guides/laravel-rust": "/docs/integrations/laravel-rust",
  "/docs/guides/link-alerts-to-runbooks": "/docs/alerts/link-alerts-to-runbooks",
  "/docs/guides/production-telemetry": "/docs/integrations/production-telemetry",
  "/docs/guides/publishing-resources": "/docs/resources-as-code/publishing-resources",
  "/docs/guides/resource-monitoring": "/docs/ci-insights/resource-monitoring",
  "/docs/guides/self-hosting": "/docs/self-hosting",
  "/docs/guides/set-up-notifications": "/docs/alerts/set-up-alert-notifications",
  "/docs/guides/setup-new-repo": "/docs/integrations/github-actions",
  "/docs/guides/writing-good-alerts": "/docs/alerts/writing-good-alerts",
  "/docs/reference/mcp": "/docs/coding-agents/mcp-server",
  "/docs/reference/skills": "/docs/coding-agents/skills",
  "/docs/reference/alert-queries": "/docs/reference/alert-query-patterns",
  "/docs/reference/alert-spec": "/docs/reference/alert-rule-spec",
  "/docs/reference/attributes": "/docs/reference/attribute-columns",
  "/docs/reference/datemath": "/docs/reference/datemath-expressions",
  "/docs/reference/retention": "/docs/reference/data-retention",
};

/** A permanent redirect from a moved docs page, or its Markdown, to where it lives now */
export function movedDocsRedirect(url: URL): Response | undefined {
  const markdown = url.pathname.endsWith(".md");
  const target = MOVED_DOCS[markdown ? url.pathname.slice(0, -3) : url.pathname];
  if (!target) return undefined;
  const location = `${target}${markdown ? ".md" : ""}${url.search}`;
  return new Response(null, { status: 308, headers: { location } });
}
