import { CodeBlock } from "@everr/ui/components/code-block";
import { CopyValueButton } from "@everr/ui/components/detail-panel";
import { ToggleGroup, ToggleGroupItem } from "@everr/ui/components/toggle-group";
import { Fragment, useState } from "react";
import { sourceLink } from "../../profiles/model/source-link";
import type { ResolvedFrame } from "../data/types";
import { ErrorDetailSection } from "./error-detail-section";

/** The frames source maps gave a stack trace, and the build they were looked up for. */
export type StackResolution = {
  frames: ResolvedFrame[];
  service: string;
  version: string;
};

type StackLine = { text: string; frame?: ResolvedFrame };

/**
 * A stack trace. As the runtime wrote it, or, once source maps resolve some of
 * its frames, with each resolved frame at its original function, file and line.
 */
export function ErrorStacktrace({
  stacktrace,
  message,
  title = "Stack trace",
  emptyText,
  resolution,
}: {
  stacktrace: string;
  /** The exception message. The copy control puts it before the stack trace. */
  message?: string;
  title?: string;
  /** Shown when there is no stack trace. Without it the section is absent. */
  emptyText?: string;
  resolution?: StackResolution;
}) {
  const [view, setView] = useState<"original" | "minified">("original");

  if (stacktrace.trim().length === 0) {
    if (!emptyText) return null;
    return (
      <ErrorDetailSection title={title}>
        <p className="text-muted-foreground text-xs">{emptyText}</p>
      </ErrorDetailSection>
    );
  }

  const frames = resolution?.frames ?? [];
  const resolved = frames.some((frame) => frame.file !== "");
  const lines = resolved && view === "original" ? stackLines(stacktrace, frames) : undefined;
  const shown = lines ? lines.map(lineText).join("\n") : stacktrace;
  const copyValue = message ? `${message}\n\n${shown}` : shown;
  // A browser stack that no map resolved. A server stack has file paths, which
  // no source map could resolve, so it gets no hint.
  const missingMaps =
    resolution && !resolved && frames.some((frame) => /^https?:\/\//.test(frame.url));

  return (
    <ErrorDetailSection
      title={title}
      description={
        missingMaps ? (
          <span className="min-w-0">
            No source maps for <Token>{resolution.service}</Token>{" "}
            {resolution.version ? <Token>{resolution.version}</Token> : "without a version"}
          </span>
        ) : undefined
      }
      actions={
        <>
          {resolved ? (
            <ToggleGroup
              value={[view]}
              variant="outline"
              size="sm"
              spacing={0}
              onValueChange={(next) => {
                if (next[0] === "original" || next[0] === "minified") setView(next[0]);
              }}
              aria-label="Stack trace view"
            >
              <ToggleGroupItem value="original" className="px-2.5">
                Original
              </ToggleGroupItem>
              <ToggleGroupItem value="minified" className="px-2.5">
                Minified
              </ToggleGroupItem>
            </ToggleGroup>
          ) : null}
          <CopyValueButton value={copyValue} className="opacity-100" />
        </>
      }
    >
      <CodeBlock className="bg-muted/20 max-h-[32rem] rounded-md border">
        <code className="font-mono">
          {lines
            ? lines.map((line, i) => (
                // oxlint-disable-next-line react/no-array-index-key -- Lines have no identity but their place.
                <Fragment key={i}>
                  {i > 0 ? "\n" : null}
                  <StackLineView line={line} />
                </Fragment>
              ))
            : stacktrace}
        </code>
      </CodeBlock>
    </ErrorDetailSection>
  );
}

/**
 * The stack's lines, each frame on the line it was printed on. Frames come in
 * stack order, so each is found at or after the line of the one before.
 */
function stackLines(stacktrace: string, frames: ResolvedFrame[]): StackLine[] {
  const lines: StackLine[] = stacktrace.split("\n").map((text) => ({ text }));
  let next = 0;
  for (const frame of frames) {
    const position = `${frame.url}:${frame.line}:${frame.col}`;
    const index = lines.findIndex((line, i) => i >= next && line.text.includes(position));
    const line = lines[index];
    if (!line) continue;
    lines[index] = { text: line.text, frame };
    next = index + 1;
  }
  return lines;
}

/** A name that moves to the next line whole, and breaks only when longer than a line. */
function Token({ children }: { children: string }) {
  return <span className="inline-block max-w-full [overflow-wrap:anywhere]">{children}</span>;
}

function functionName(frame: ResolvedFrame): string {
  return frame.function || frame.fn || "<anonymous>";
}

function position(frame: ResolvedFrame): string {
  return `${frame.file}:${frame.origLine}:${frame.origCol}`;
}

function indent(text: string): string {
  return text.slice(0, text.length - text.trimStart().length);
}

/** A line as the Original view shows and copies it. */
function lineText({ text, frame }: StackLine): string {
  if (!frame?.file) return text;
  return `${indent(text)}at ${functionName(frame)} (${position(frame)})`;
}

function StackLineView({ line }: { line: StackLine }) {
  const frame = line.frame;
  if (!frame?.file) {
    // Not a frame, or a frame no map resolved: as the runtime printed it.
    return frame ? <span className="text-muted-foreground">{line.text}</span> : line.text;
  }
  const href = sourceLink(frame, frame.file, frame.origLine);
  return (
    <span>
      {`${indent(line.text)}at `}
      <span className="text-foreground font-medium">{functionName(frame)}</span>
      {" ("}
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="decoration-muted-foreground/50 hover:decoration-foreground focus-visible:ring-ring rounded-sm underline underline-offset-2 outline-none focus-visible:ring-2"
        >
          {position(frame)}
        </a>
      ) : (
        position(frame)
      )}
      {")"}
    </span>
  );
}
