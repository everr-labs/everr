import { ArrowRight, Cloud, Globe, Laptop, Server } from "lucide-react";
import type { ReactNode } from "react";

// Where telemetry goes: each source, the key it carries, and where it lands
export const ROUTES: { from: Node; via: string; to: Node }[] = [
  {
    from: { icon: <Server />, title: "Your app", detail: "OpenTelemetry SDK" },
    via: "OTLP",
    to: { icon: <Laptop />, title: "Local collector", detail: "everr local, during development" },
  },
  {
    from: { icon: <Server />, title: "Your app", detail: "OpenTelemetry SDK" },
    via: "OTLP + API key",
    to: { icon: <Cloud />, title: "Everr", detail: "Cloud or self-hosted" },
  },
  {
    from: { icon: <Globe />, title: "Web page", detail: "@everr/otel-web" },
    via: "OTLP + public key",
    to: { icon: <Cloud />, title: "Everr", detail: "Cloud or self-hosted" },
  },
];

type Node = { icon: ReactNode; title: string; detail: string };

export function SignalFlow() {
  return (
    <div className="not-prose my-6 flex flex-col gap-3">
      {ROUTES.map((route) => (
        <div
          key={`${route.from.title}-${route.to.title}`}
          className="grid items-center gap-3 sm:grid-cols-[1fr_auto_1fr]"
        >
          <FlowNode {...route.from} />
          <div className="flex items-center gap-2 px-1 text-xs font-medium text-fd-muted-foreground sm:flex-col sm:gap-1">
            <span className="rounded-full border bg-fd-secondary px-2 py-0.5 font-mono whitespace-nowrap">
              {route.via}
            </span>
            <ArrowRight className="size-4 rotate-90 text-fd-primary sm:rotate-0" />
          </div>
          <FlowNode {...route.to} />
        </div>
      ))}
    </div>
  );
}

function FlowNode({ icon, title, detail }: Node) {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-fd-card p-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-fd-primary/10 text-fd-primary [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex flex-col">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-fd-muted-foreground">{detail}</span>
      </span>
    </div>
  );
}
