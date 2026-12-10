import { createFileRoute } from "@tanstack/react-router";
import { findPath } from "fumadocs-core/page-tree";
import { DOCS_SECTION_ID, sectionColor } from "@/components/docs/sections";
import { shareImageHead } from "@/lib/og-cache";
import { renderShareImage, ShareImageBody } from "@/lib/share-image";
import { source } from "@/lib/source";

function docsPage(splat: string | undefined) {
  return source.getPage(splat ? splat.split("/") : []);
}

// Where the page sits in the sidebar: its section and the group above it, as "Integrations"
// or "Alerts". The Docs tab itself is the card's label already
function sidebarPath(url: string, title: string) {
  const path = findPath(
    source.getPageTree().children,
    (node) => node.type === "page" && node.url === url,
  );
  return (path ?? [])
    .filter((node) => node.type !== "page" && node.$id !== DOCS_SECTION_ID)
    .map((node) => node.name)
    .filter((name): name is string => typeof name === "string" && name !== title);
}

export const Route = createFileRoute("/api/og/docs/$")({
  server: {
    handlers: {
      HEAD: ({ params }) =>
        docsPage(params._splat) ? shareImageHead() : new Response(undefined, { status: 404 }),
      GET: async ({ params }) => {
        const page = docsPage(params._splat);

        if (!page) {
          return new Response(undefined, { status: 404 });
        }

        const { title, heading, description } = page.data;
        return renderShareImage(
          "Docs",
          <ShareImageBody
            eyebrow={sidebarPath(page.url, title).join("  /  ")}
            eyebrowColor={sectionColor(page.url)}
            title={heading ?? title}
            description={description}
          />,
        );
      },
    },
  },
});
