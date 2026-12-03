import { cn } from "@everr/ui/lib/utils";
import Link from "fumadocs-core/link";
import type * as PageTree from "fumadocs-core/page-tree";
import { DocsTitle } from "fumadocs-ui/layouts/notebook/page";
import { ArrowRight, Check, Copy } from "lucide-react";
import { type ReactNode, createContext, use, useRef, useState } from "react";
import { Mascot } from "@/components/mascot";
import { Button } from "@/components/ui/button";
import { docsSections, sectionAccent, sectionPages } from "./sections";

/** The docs page tree, for home components that list the sections */
export const HomeTreeContext = createContext<PageTree.Root | null>(null);

const INSTALL_COMMAND = "curl -fsSL https://everr.dev/install.sh | sh";

export function DocsHero({ title, description }: { title: string; description?: string }) {
  return (
    <header className="relative grid items-center gap-10 pt-4 pb-6 md:grid-cols-[minmax(0,1fr)_17rem] md:pt-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col items-start">
        <DocsTitle className="display animate-[rise_0.8s_var(--ease-out-expo)_0.05s_both] text-[clamp(2.5rem,6vw,4rem)]">
          {title}
        </DocsTitle>
        {description && (
          <p className="mt-5 max-w-xl animate-[rise_0.8s_var(--ease-out-expo)_0.1s_both] text-lg leading-[1.55] text-pretty text-fd-muted-foreground">
            {description}
          </p>
        )}
        <div className="mt-8 flex animate-[rise_0.8s_var(--ease-out-expo)_0.15s_both] flex-wrap items-center gap-3">
          <Button
            className="h-11 px-5 text-sm"
            nativeButton={false}
            render={<Link href="/docs/quick-start/installation" />}
          >
            Start the quick start
            <ArrowRight />
          </Button>
          <Button
            variant="secondary"
            className="h-11 px-5 text-sm"
            nativeButton={false}
            render={<Link href="/docs/whats-opentelemetry" />}
          >
            What&apos;s OpenTelemetry?
          </Button>
        </div>
        <CopyCommand
          command={INSTALL_COMMAND}
          className="mt-6 animate-[rise_0.8s_var(--ease-out-expo)_0.2s_both]"
        />
      </div>
      <HeroArt />
    </header>
  );
}

// The mascot on a glow, with the three signals it watches orbiting it. Decoration: phones skip it
function HeroArt() {
  return (
    <div aria-hidden="true" className="relative hidden aspect-square md:block">
      <div className="absolute inset-[8%] rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--primary)_22%,transparent),transparent)]" />
      <div className="absolute inset-[4%] rounded-full border border-dashed border-fd-border" />
      <div className="absolute inset-[20%] rounded-full border border-fd-border/70" />
      <div className="absolute inset-[27%] animate-[pop_1s_var(--ease-out-expo)_0.1s_both]">
        <Mascot
          glow
          reach={40}
          eyesClassName="fill-primary"
          raysClassName="fill-primary"
          className="size-full text-fd-foreground"
        />
      </div>
      <SignalChip className="top-[9%] left-[2%] [--chip:var(--ctp-blue)] [animation-delay:0.35s]">
        trace
      </SignalChip>
      <SignalChip className="top-[44%] -right-[4%] [--chip:var(--ctp-green)] [animation-delay:0.45s]">
        log
      </SignalChip>
      <SignalChip className="bottom-[6%] left-[10%] [--chip:var(--ctp-peach)] [animation-delay:0.55s]">
        metric
      </SignalChip>
    </div>
  );
}

function SignalChip({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        "absolute flex animate-[pop_0.8s_var(--ease-out-expo)_both] items-center gap-1.5 rounded-full border bg-fd-card px-2.5 py-1 font-mono text-xs text-fd-muted-foreground shadow-lg shadow-black/30",
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-(--chip) shadow-[0_0_8px_var(--chip)]" />
      {children}
    </span>
  );
}

function CopyCommand({ command, className }: { command: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copy = async () => {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    clearTimeout(reset.current);
    reset.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div
      className={cn(
        "flex max-w-full items-center gap-3 rounded-lg border bg-fd-card/70 py-1.5 pr-1.5 pl-3.5 font-mono text-sm",
        className,
      )}
    >
      <span className="text-primary select-none">$</span>
      <code className="min-w-0 overflow-x-auto whitespace-nowrap text-fd-foreground [scrollbar-width:none]">
        {command}
      </code>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? "Copied" : "Copy the install command"}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-fd-muted-foreground transition-colors hover:bg-fd-accent hover:text-fd-foreground [&_svg]:size-3.5"
      >
        {copied ? <Check className="text-primary" /> : <Copy />}
      </button>
    </div>
  );
}

/** The mission, set larger than body text */
export function Lead({ children }: { children: ReactNode }) {
  return (
    <div className="not-prose my-10 flex max-w-3xl flex-col gap-4 border-l-2 border-primary/60 pl-5 text-base leading-relaxed md:text-lg text-pretty text-fd-foreground/85 [&_p]:m-0">
      {children}
    </div>
  );
}

// Each stage of the flow wears its own color, as `--stage`. Whole classes, so Tailwind finds them
const STAGE_ACCENTS = [
  "[--stage:var(--ctp-blue)]",
  "[--stage:var(--ctp-green)]",
  "[--stage:var(--ctp-peach)]",
];

export function Flow({ children }: { children: ReactNode }) {
  return <ol className="not-prose my-6 grid gap-4 md:grid-cols-3">{children}</ol>;
}

/** A stage of how Everr works, with the command that does it. Its place in the flow sets its color */
export function FlowStep({
  icon,
  title,
  command,
  step,
  children,
}: {
  icon: ReactNode;
  title: string;
  command: string;
  step: 1 | 2 | 3;
  children: ReactNode;
}) {
  return (
    <li
      className={cn(
        STAGE_ACCENTS[step - 1],
        "group/stage relative flex flex-col rounded-xl border bg-fd-card/40 p-5",
      )}
    >
      {/* The connector to the next stage */}
      {step < 3 && (
        <span
          aria-hidden="true"
          className="absolute top-9 -right-4 z-10 hidden size-4 items-center justify-center text-fd-muted-foreground md:flex [&_svg]:size-4"
        >
          <ArrowRight />
        </span>
      )}
      <div className="flex items-center gap-3">
        <span className="relative flex size-10 items-center justify-center rounded-lg bg-(--stage)/12 text-(--stage) ring-1 ring-(--stage)/25 [&_svg]:size-5">
          {icon}
        </span>
        <span className="flex flex-col">
          <span className="font-mono text-[0.6875rem] tracking-wider text-(--stage) uppercase">
            Step {step}
          </span>
          <span className="text-base font-semibold">{title}</span>
        </span>
      </div>
      <p className="mt-4 mb-4 text-sm leading-relaxed text-fd-muted-foreground">{children}</p>
      <code className="mt-auto block truncate rounded-md border bg-fd-background/60 px-2.5 py-1.5 font-mono text-xs text-fd-foreground/80">
        <span className="text-(--stage) select-none">$ </span>
        {command}
      </code>
    </li>
  );
}

export function Pillars({ children }: { children: ReactNode }) {
  return <div className="not-prose my-6 grid gap-4 sm:grid-cols-2">{children}</div>;
}

const PILLAR_ACCENTS = {
  blue: "[--pillar:var(--ctp-blue)]",
  mauve: "[--pillar:var(--ctp-mauve)]",
  green: "[--pillar:var(--ctp-green)]",
  peach: "[--pillar:var(--ctp-peach)]",
};

export function Pillar({
  icon,
  title,
  href,
  accent,
  children,
}: {
  icon: ReactNode;
  title: string;
  href: string;
  accent: keyof typeof PILLAR_ACCENTS;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        PILLAR_ACCENTS[accent],
        "group relative flex gap-4 overflow-hidden rounded-xl border bg-fd-card/40 p-5 transition-colors hover:border-(--pillar)/40 hover:bg-(--pillar)/4",
      )}
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-(--pillar)/12 text-(--pillar) [&_svg]:size-5">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex items-center gap-1.5 font-semibold">
          {title}
          <ArrowRight className="size-3.5 -translate-x-1 text-(--pillar) opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" />
        </span>
        <span className="text-sm leading-relaxed text-fd-muted-foreground">{children}</span>
      </span>
    </Link>
  );
}

const MAX_LINKS = 6;

// One panel per docs section, built from the page tree so it follows the sidebars
export function SectionPanels() {
  const tree = use(HomeTreeContext);
  if (!tree) return null;
  const sections = docsSections(tree);
  return (
    <div className="not-prose grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {sections.map((section) => (
        <SectionPanel key={section.$id ?? section.index?.url} section={section} />
      ))}
    </div>
  );
}

function SectionPanel({ section }: { section: PageTree.Folder }) {
  const { url, pages } = sectionPages(section);
  const shown = pages.slice(0, MAX_LINKS);
  // The panel spans three rows of the grid (header, links, more) and shares them with its
  // neighbors, so headers in a row line up whatever the length of their descriptions
  return (
    <section
      className={cn(
        sectionAccent(url),
        "row-span-3 grid grid-rows-subgrid gap-0 rounded-xl border bg-card/40 transition-colors hover:border-(--nav-accent)/30",
      )}
    >
      <Link href={url} className="group flex items-start gap-3 p-4 pb-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-(--nav-accent)/12 text-(--nav-accent) [&_svg]:size-4">
          {section.icon}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium group-hover:text-white">{section.name}</span>
          {section.description && (
            <span className="text-xs leading-relaxed text-muted-foreground">
              {section.description}
            </span>
          )}
        </span>
      </Link>
      <ul className="flex flex-col border-t px-2 py-2">
        {shown.map((page) => (
          <li key={page.url}>
            <Link
              href={page.url}
              className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-(--nav-accent)/8 hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-(--nav-accent)/75"
            >
              {page.icon}
              <span className="truncate">{page.name}</span>
            </Link>
          </li>
        ))}
      </ul>
      {pages.length > shown.length && (
        <Link
          href={url}
          className="flex items-center gap-1.5 border-t px-4 py-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {pages.length - shown.length} more pages
          <ArrowRight className="size-3.5" />
        </Link>
      )}
    </section>
  );
}
