import { Cloud, HardDrive, Laptop } from "lucide-react";
import type { ReactNode } from "react";

export type Availability = "cloud" | "self-hosted" | "local";
export type Signal = "traces" | "logs" | "metrics" | "errors" | "profiles";

const AVAILABILITY: Record<Availability, { label: string; icon: ReactNode }> = {
  cloud: { label: "Everr Cloud", icon: <Cloud /> },
  "self-hosted": { label: "Self-hosted", icon: <HardDrive /> },
  local: { label: "Local", icon: <Laptop /> },
};

// The colors the app's Telemetry Usage dashboard pins to each signal
const SIGNAL_COLOR: Record<Signal, string> = {
  traces: "#f6eb55",
  logs: "#9355f6",
  metrics: "#55cef6",
  errors: "var(--destructive)",
  profiles: "#f69255",
};

export function PageMeta({
  availability,
  signals,
}: {
  availability?: Availability[];
  signals?: Signal[];
}) {
  if (!availability?.length && !signals?.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {availability?.map((where) => (
        <span
          key={where}
          className="inline-flex items-center gap-1.5 rounded-full border bg-fd-card px-2.5 py-1 text-fd-muted-foreground [&_svg]:size-3.5"
        >
          {AVAILABILITY[where].icon}
          {AVAILABILITY[where].label}
        </span>
      ))}
      {signals?.length ? (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="text-fd-muted-foreground">Sends</span>
          {signals.map((signal) => (
            <span
              key={signal}
              className="inline-flex items-center gap-1.5 rounded-full border bg-fd-card px-2.5 py-1 capitalize"
            >
              <span className="size-2 rounded-full" style={{ background: SIGNAL_COLOR[signal] }} />
              {signal}
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
}
