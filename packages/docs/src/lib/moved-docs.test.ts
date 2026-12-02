import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { MOVED_DOCS, movedDocsRedirect } from "./moved-docs";

const docsRoot = join(dirname(fileURLToPath(import.meta.url)), "../../content/docs");

// The MDX file a docs URL renders: /docs/a/b is a/b.mdx, or a/b/index.mdx for a section
function isPage(url: string) {
  const path = url.slice("/docs/".length);
  return existsSync(join(docsRoot, `${path}.mdx`)) || existsSync(join(docsRoot, path, "index.mdx"));
}

function redirectFor(path: string) {
  const response = movedDocsRedirect(new URL(`https://everr.dev${path}`));
  return response && { status: response.status, location: response.headers.get("location") };
}

describe("moved docs redirect", () => {
  it("permanently redirects a moved page to its new path, keeping the query", () => {
    expect(redirectFor("/docs/reference/mcp")).toEqual({
      status: 308,
      location: "/docs/coding-agents/mcp-server",
    });
    expect(redirectFor("/docs/learn/install?ref=cli")).toEqual({
      status: 308,
      location: "/docs/quick-start/installation?ref=cli",
    });
  });

  it("redirects a moved page's Markdown to the new page's Markdown", () => {
    expect(redirectFor("/docs/guides/debug-ci.md")).toEqual({
      status: 308,
      location: "/docs/ci-insights/debug-your-ci.md",
    });
  });

  // A page renamed again later would leave a redirect pointing at nothing, and a page brought back
  // at an old path would be hidden behind its redirect
  it("sends every old path, which is no page now, to a page that exists", () => {
    for (const [from, to] of Object.entries(MOVED_DOCS)) {
      expect(isPage(from), from).toBe(false);
      expect(isPage(to), to).toBe(true);
    }
  });

  it("leaves pages that did not move alone", () => {
    expect(redirectFor("/docs/reference/cli")).toBeUndefined();
    expect(redirectFor("/docs/quick-start/installation")).toBeUndefined();
    expect(redirectFor("/docs/learn")).toBeUndefined();
  });
});
