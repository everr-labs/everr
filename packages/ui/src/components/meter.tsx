import { cn } from "@everr/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

// Always w-full: how wide a meter should be is the container's decision.
const meterTrack = cva("relative block w-full overflow-hidden rounded-full", {
  variants: {
    tone: {
      neutral: "bg-muted",
      warning: "bg-warning/15",
      danger: "bg-destructive/25",
    },
    size: { sm: "h-1", md: "h-1.5" },
  },
  defaultVariants: { tone: "neutral", size: "md" },
});

const meterFill = cva(
  "absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ease-[cubic-bezier(0.19,1,0.22,1)]",
  {
    variants: {
      tone: {
        healthy: "bg-success",
        warning: "bg-warning",
        danger: "bg-destructive",
        /** A trailing/other value behind the headline one. */
        ghost: "bg-muted-foreground/30",
        /** A share of a total, where no health reading is implied. */
        chart: "bg-[var(--chart-1)]",
        /** A plain reading, neither good nor bad. */
        neutral: "bg-foreground/50",
      },
    },
    defaultVariants: { tone: "healthy" },
  },
);

export type MeterFillTone = NonNullable<VariantProps<typeof meterFill>["tone"]>;

export type MeterLayer = {
  /** 0..100. Values at or below zero are not painted. */
  pct: number;
  tone: MeterFillTone;
};

/**
 * A horizontal meter: a rounded track with one or more fills painted over it.
 * The one primitive behind every "how full / how close to the line" bar
 * (error budgets, burn, quota); tone and height are variants so the health
 * vocabulary is declared once, not as per-caller class strings.
 *
 * Purely decorative: `aria-hidden`, and every caller prints the figure it
 * encodes next to it, which is the accessible value.
 */
export function Meter({
  layers,
  tone,
  size,
  className,
}: {
  /** Painted in order, so a later layer sits over an earlier one. */
  layers: MeterLayer[];
  className?: string;
} & VariantProps<typeof meterTrack>) {
  return (
    <span aria-hidden className={cn(meterTrack({ tone, size }), className)}>
      {layers.map(
        (layer, i) =>
          layer.pct > 0 && (
            <span
              // A fixed, ordered stack per call site; never reordered.
              // oxlint-disable-next-line react/no-array-index-key -- Layers are a fixed ordered decorative stack and never reorder.
              key={i}
              className={meterFill({ tone: layer.tone })}
              style={{ width: `${Math.min(100, layer.pct)}%` }}
            />
          ),
      )}
    </span>
  );
}
