import type * as PageTree from "fumadocs-core/page-tree";

// Each docs section wears an accent from the app's sidebar palette, as `--nav-accent`.
// Whole classes, so Tailwind finds them here.
const SECTION_ACCENTS: Record<string, string> = {
  integrations: "[--nav-accent:var(--ctp-mauve)]",
  "self-hosting": "[--nav-accent:var(--ctp-teal)]",
  reference: "[--nav-accent:var(--ctp-peach)]",
};

// The Docs tab: the docs home, Get started and the features
const DEFAULT_ACCENT = "[--nav-accent:var(--ctp-blue)]";

/** The accent class of the section a docs URL belongs to: its first segment after /docs */
export function sectionAccent(url: string) {
  const section = url.split("/")[2];
  return (section && SECTION_ACCENTS[section]) ?? DEFAULT_ACCENT;
}

// The same accents as colours, for the share images, which render outside the page's CSS
const SECTION_COLORS: Record<string, string> = {
  integrations: "#cba6f7",
  "self-hosting": "#94e2d5",
  reference: "#fab387",
};
const DEFAULT_COLOR = "#89b4fa";

/** The accent colour of the section a docs URL belongs to */
export function sectionColor(url: string) {
  const section = url.split("/")[2];
  return (section && SECTION_COLORS[section]) ?? DEFAULT_COLOR;
}

/** The `$id` of the Docs section, the folder the source wraps the top-level pages in */
export const DOCS_SECTION_ID = "docs";

/** The docs sections past the Docs one (whose pages the docs home shows itself), in tab order */
export function docsSections(tree: PageTree.Root) {
  return tree.children.filter(
    (node): node is PageTree.Folder =>
      node.type === "folder" && Boolean(node.root) && node.$id !== DOCS_SECTION_ID,
  );
}

/** A section's own URL (its index, /docs/<section>) and the pages under it, in sidebar order */
export function sectionPages(section: PageTree.Folder) {
  const items = treeItems(section.children);
  const index = section.index ?? items.find((page) => page.url.split("/").length === 3);
  const pages = items.filter((page) => page.url !== index?.url);
  return { url: index?.url ?? pages[0]?.url ?? "/docs", pages };
}

function treeItems(nodes: PageTree.Node[]): PageTree.Item[] {
  return nodes.flatMap((node) => {
    if (node.type === "page") return [node];
    if (node.type === "folder") {
      return [...(node.index ? [node.index] : []), ...treeItems(node.children)];
    }
    return [];
  });
}
