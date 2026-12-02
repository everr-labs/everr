import { getRequestURL } from "nitro/h3";
import { docsMarkdownResponse } from "../src/lib/llms";
import { docsMarkdownPageOptions } from "../src/lib/markdown-components";
import { movedDocsRedirect } from "../src/lib/moved-docs";
import { source } from "../src/lib/source";

// The dev server's stand-in for middleware/docs-markdown.ts, which Vite's dev middleware runs
// before: answers the same way
export default function handler(event: Parameters<typeof getRequestURL>[0]) {
  const url = getRequestURL(event);
  const pathname = url.searchParams.get("pathname") ?? "";
  const moved = movedDocsRedirect(new URL(pathname, url.origin));
  if (moved) return moved;
  return docsMarkdownResponse(source, pathname, docsMarkdownPageOptions(source.getPageTree()));
}
