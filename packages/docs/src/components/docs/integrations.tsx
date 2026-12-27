import {
  SiCloudflareworkers,
  SiGithubactions,
  SiJavascript,
  SiLaravel,
  SiNodedotjs,
  SiOpentelemetry,
  SiPhp,
  SiSupabase,
  SiSymfony,
  SiTanstack,
  SiVercel,
} from "@icons-pack/react-simple-icons";
import { cn } from "@everr/ui/lib/utils";
import Link from "fumadocs-core/link";
import { Droplet } from "lucide-react";
import type { ComponentType } from "react";

type Integration = {
  name: string;
  summary: string;
  Logo: ComponentType<{ className?: string; title?: string; "aria-hidden"?: boolean }>;
  /** Unset while the integration has no page yet */
  href?: string;
};

export const INTEGRATIONS: Integration[] = [
  {
    name: "Browser telemetry",
    summary: "Web vitals, errors, and analytics with @everr/otel-web",
    Logo: SiJavascript,
    href: "/docs/integrations/browser-telemetry",
  },
  {
    name: "Laravel (PHP-FPM)",
    summary: "Request traces, SQL queries, reported exceptions, and queue workers",
    Logo: SiLaravel,
    href: "/docs/integrations/laravel-php",
  },
  {
    name: "Laravel Go",
    summary: "Traces, logs, grouped errors, and profiles",
    Logo: SiLaravel,
    href: "/docs/integrations/laravel-go",
  },
  {
    name: "Laravel Rust",
    summary: "Traces, logs, and grouped errors",
    Logo: SiLaravel,
    href: "/docs/integrations/laravel-rust",
  },
  {
    name: "Cloudflare Workers",
    summary: "Traces and logs with Cloudflare's OTLP export",
    Logo: SiCloudflareworkers,
    href: "/docs/integrations/cloudflare-workers",
  },
  {
    name: "Vercel",
    summary: "Traces with a Vercel Trace Drain",
    Logo: SiVercel,
    href: "/docs/integrations/vercel",
  },
  {
    name: "Supabase",
    summary: "Logs with a Supabase log drain",
    Logo: SiSupabase,
    href: "/docs/integrations/supabase",
  },
  {
    name: "Any OpenTelemetry SDK",
    summary: "Point an OTLP exporter at Everr",
    Logo: SiOpentelemetry,
    href: "/docs/integrations/production-telemetry",
  },
  {
    name: "OpenTelemetry Collector",
    summary: "Forward from the collector you already run",
    Logo: SiOpentelemetry,
    href: "/docs/integrations/production-telemetry#forwarding-from-your-own-collector",
  },
  {
    name: "GitHub Actions",
    summary: "Workflow runs, runner metrics, and cost",
    Logo: SiGithubactions,
    href: "/docs/integrations/github-actions",
  },
  { name: "Node.js", summary: "Profiles and uncaught errors", Logo: SiNodedotjs },
  {
    name: "TanStack Start",
    summary: "Route templates and server functions, server and browser",
    Logo: SiTanstack,
    href: "/docs/integrations/tanstack-start",
  },
  {
    name: "PHP",
    summary: "Requests, PDO queries, logs, and runtime metrics on PHP-FPM",
    Logo: SiPhp,
    href: "/docs/integrations/php",
  },
  {
    name: "Symfony",
    summary: "Route templates, Messenger jobs, and queue metrics on PHP-FPM",
    Logo: SiSymfony,
    href: "/docs/integrations/symfony",
  },
  {
    name: "Blood",
    summary: "HTTP requests, outgoing calls, SQL queries, logs, metrics, and errors",
    Logo: Droplet,
    href: "/docs/integrations/blood",
  },
];

export function IntegrationGrid({ className }: { className?: string }) {
  return (
    <div className={cn("not-prose grid gap-3 sm:grid-cols-2 lg:grid-cols-3", className)}>
      {INTEGRATIONS.map((integration) => (
        <IntegrationTile key={integration.name} {...integration} />
      ))}
    </div>
  );
}

function IntegrationTile({ name, summary, Logo, href }: Integration) {
  const body = (
    <>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/30">
        <Logo className="size-4" title="" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-fd-foreground">
          {name}
          {!href && (
            <span className="rounded-full border px-1.5 text-[0.625rem] font-medium text-fd-muted-foreground">
              Soon
            </span>
          )}
        </span>
        <span className="text-xs text-fd-muted-foreground">{summary}</span>
      </span>
    </>
  );
  const tile = "flex items-center gap-3 rounded-md border bg-card/40 p-3";
  if (!href) return <div className={cn(tile, "opacity-60")}>{body}</div>;
  return (
    <Link href={href} className={cn(tile, "transition-colors hover:bg-muted/30")}>
      {body}
    </Link>
  );
}
