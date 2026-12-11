import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import type { ErrorsRepositoryLike } from "../data/repository";
import type { ErrorIssueDetail, ErrorOccurrence, ResolvedFrame } from "../data/types";
import { ErrorDetail } from "./error-detail";

const BUNDLE = "https://app.example/assets/index-a1b2c3.js";
const STACK = [
  "Error: cannot average an empty list",
  `    at n (${BUNDLE}:1:32)`,
  `    at a (${BUNDLE}:3:36)`,
  "    at Array.map (<anonymous>)",
  `    at t (${BUNDLE}:4:10)`,
].join("\n");

function frame(
  url: string,
  line: number,
  col: number,
  fn: string,
  resolved?: Partial<ResolvedFrame>,
): ResolvedFrame {
  return {
    fn,
    url,
    line,
    col,
    file: "",
    origLine: 0,
    origCol: 0,
    function: "",
    repository: "",
    revision: "",
    ...resolved,
  };
}

const source = { repository: "https://github.com/example/web", revision: "4f2c9e1" };
// Two frames resolved, the third has no segment in the map.
const PARTLY_RESOLVED = [
  frame(BUNDLE, 1, 32, "n", {
    file: "src/math.ts",
    origLine: 2,
    origCol: 9,
    function: "divide",
    ...source,
  }),
  frame(BUNDLE, 3, 36, "a", { file: "src/stats.ts", origLine: 5, origCol: 10, ...source }),
  frame(BUNDLE, 4, 10, "t"),
];

function issue(stack: string, version = "1.4.2"): ErrorIssueDetail {
  const occurrence: ErrorOccurrence = {
    timestampRank: 1,
    fingerprint: "fp-1",
    timestamp: "2026-12-11 10:05:00.000000000",
    serviceName: "web",
    traceId: "",
    spanId: "",
    body: "",
    exceptionType: "Error",
    exceptionMessage: "cannot average an empty list",
    exceptionStacktrace: stack,
    resourceAttributes: version ? { "service.version": version } : {},
    logAttributes: {},
    scopeAttributes: {},
  };
  return {
    summary: {
      fingerprint: "fp-1",
      exceptionType: "Error",
      exceptionMessage: occurrence.exceptionMessage,
      body: "",
      latestServiceName: "web",
      services: ["web"],
      occurrenceCount: 1,
      traceCount: 0,
      firstSeen: occurrence.timestamp,
      lastSeen: occurrence.timestamp,
      latestTraceId: "",
      latestSpanId: "",
      latestTimestamp: occurrence.timestamp,
      trend: [1],
    },
    latest: occurrence,
    occurrences: [occurrence],
  };
}

function renderDetail(
  detail: ErrorIssueDetail,
  symbolicateStack?: ErrorsRepositoryLike["symbolicateStack"],
) {
  const repo = {
    getIssue: vi.fn().mockResolvedValue(detail),
    symbolicateStack,
  } as unknown as ErrorsRepositoryLike;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ErrorDetail
        repo={repo}
        fingerprint="fp-1"
        timeRange={{ from: "now-1h", to: "now" }}
        service={[]}
        withRecording={false}
        occurrence=""
        renderOccurrenceLink={({ className, children }) => (
          <a href="?" className={className}>
            {children}
          </a>
        )}
      />
    </QueryClientProvider>,
  );
}

function stackSection() {
  return screen.getByRole("heading", { name: "Stack trace" }).closest("section") as HTMLElement;
}

async function copiedText(section: HTMLElement) {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  await userEvent.click(within(section).getByRole("button", { name: "Copy value" }));
  return writeText.mock.calls[0]?.[0] as string;
}

describe("ErrorDetail resolved stack trace", () => {
  it("shows the raw stack, then each resolved frame at its original place", async () => {
    let answer: (frames: ResolvedFrame[]) => void = () => {};
    const symbolicate = vi.fn(() => new Promise<ResolvedFrame[]>((resolve) => (answer = resolve)));
    renderDetail(issue(STACK), symbolicate);

    await screen.findByRole("heading", { name: "Stack trace" });
    expect(stackSection()).toHaveTextContent(`at n (${BUNDLE}:1:32)`);
    expect(symbolicate).toHaveBeenCalledWith({ service: "web", version: "1.4.2", stack: STACK });

    answer(PARTLY_RESOLVED);
    const link = await screen.findByRole("link", { name: "src/math.ts:2:9" });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/example/web/blob/4f2c9e1/src/math.ts#L2",
    );
    const section = stackSection();
    expect(section).toHaveTextContent("at divide (src/math.ts:2:9)");
    // The map names no function here, so the minified name stays.
    expect(section).toHaveTextContent("at a (src/stats.ts:5:10)");
    // Lines that are not resolved frames keep the runtime's text.
    expect(section).toHaveTextContent("Error: cannot average an empty list");
    expect(section).toHaveTextContent("at Array.map (<anonymous>)");
    expect(section).toHaveTextContent(`at t (${BUNDLE}:4:10)`);
    expect(section).not.toHaveTextContent(`${BUNDLE}:1:32`);

    expect(await copiedText(section)).toBe(
      [
        "cannot average an empty list",
        "",
        "Error: cannot average an empty list",
        "    at divide (src/math.ts:2:9)",
        "    at a (src/stats.ts:5:10)",
        "    at Array.map (<anonymous>)",
        `    at t (${BUNDLE}:4:10)`,
      ].join("\n"),
    );
  });

  it("switches back to the minified stack, and copies what it shows", async () => {
    renderDetail(issue(STACK), vi.fn().mockResolvedValue(PARTLY_RESOLVED));

    await screen.findByRole("link", { name: "src/math.ts:2:9" });
    await userEvent.click(screen.getByRole("button", { name: "Minified" }));

    const section = stackSection();
    expect(section).toHaveTextContent(`at n (${BUNDLE}:1:32)`);
    expect(within(section).queryByRole("link")).not.toBeInTheDocument();
    expect(await copiedText(section)).toBe(`cannot average an empty list\n\n${STACK}`);

    await userEvent.click(screen.getByRole("button", { name: "Original" }));
    expect(section).toHaveTextContent("at divide (src/math.ts:2:9)");
  });

  it("names the service and version that have no source maps when no frame resolved", async () => {
    renderDetail(
      issue(STACK),
      vi.fn().mockResolvedValue([frame(BUNDLE, 1, 32, "n"), frame(BUNDLE, 3, 36, "a")]),
    );

    await vi.waitFor(() =>
      expect(stackSection()).toHaveTextContent("No source maps for web 1.4.2"),
    );
    expect(screen.queryByRole("button", { name: "Minified" })).not.toBeInTheDocument();
    expect(stackSection()).toHaveTextContent(`at n (${BUNDLE}:1:32)`);
  });

  it("says when the occurrence names no version", async () => {
    renderDetail(issue(STACK, ""), vi.fn().mockResolvedValue([frame(BUNDLE, 1, 32, "n")]));

    await vi.waitFor(() =>
      expect(stackSection()).toHaveTextContent("No source maps for web without a version"),
    );
  });

  it("gives no hint for a server stack, which no source map could resolve", async () => {
    const serverStack = "Error: boom\n    at handler (/srv/app/server.js:10:5)";
    const symbolicate = vi.fn().mockResolvedValue([frame("/srv/app/server.js", 10, 5, "handler")]);
    renderDetail(issue(serverStack), symbolicate);

    await screen.findByRole("heading", { name: "Stack trace" });
    await vi.waitFor(() => expect(symbolicate).toHaveBeenCalled());
    expect(screen.queryByText(/No source maps/)).not.toBeInTheDocument();
    expect(stackSection()).toHaveTextContent("at handler (/srv/app/server.js:10:5)");
  });

  it("keeps the raw stack when the lookup fails", async () => {
    const symbolicate = vi.fn().mockRejectedValue(new Error("ClickHouse is down"));
    renderDetail(issue(STACK), symbolicate);

    await screen.findByRole("heading", { name: "Stack trace" });
    await vi.waitFor(() => expect(symbolicate).toHaveBeenCalled());
    expect(stackSection()).toHaveTextContent(`at n (${BUNDLE}:1:32)`);
    expect(screen.queryByText(/No source maps/)).not.toBeInTheDocument();
  });

  it("shows the stack as written, with no lookup, where the host stores no source maps", async () => {
    renderDetail(issue(STACK));

    await screen.findByRole("heading", { name: "Stack trace" });
    expect(stackSection()).toHaveTextContent(`at n (${BUNDLE}:1:32)`);
    expect(screen.queryByRole("button", { name: "Minified" })).not.toBeInTheDocument();
    expect(screen.queryByText(/No source maps/)).not.toBeInTheDocument();
  });

  it("does not look up an occurrence with no stack trace", async () => {
    const symbolicate = vi.fn();
    renderDetail(issue(""), symbolicate);

    expect(await screen.findByText("This occurrence has no stack trace.")).toBeInTheDocument();
    expect(symbolicate).not.toHaveBeenCalled();
  });
});
