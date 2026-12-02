import { defineEventHandler, getRequestURL } from "nitro/h3";
import { docsMarkdownResponse } from "../src/lib/llms";
import { docsMarkdownPageOptions } from "../src/lib/markdown-components";
import { movedDocsRedirect } from "../src/lib/moved-docs";
import { source } from "../src/lib/source";

export default defineEventHandler((event) => {
  const url = getRequestURL(event);
  const pathname = url.pathname;

  if (pathname !== "/docs.md" && !(pathname.startsWith("/docs/") && pathname.endsWith(".md"))) {
    return;
  }

  const moved = movedDocsRedirect(url);
  if (moved) return moved;
  return docsMarkdownResponse(source, pathname, docsMarkdownPageOptions(source.getPageTree()));
});
