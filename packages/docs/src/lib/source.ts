import { blog, devlog, docs, pages } from "fumadocs-mdx:collections/server";
import {
  SiCloudflareworkers,
  SiGithubactions,
  SiJavascript,
  SiLaravel,
  SiPhp,
  SiSupabase,
  SiSymfony,
  SiTanstack,
  SiVercel,
} from "@icons-pack/react-simple-icons";
import { type LoaderPlugin, loader } from "fumadocs-core/source";
import type * as PageTree from "fumadocs-core/page-tree";
import { House, icons } from "lucide-react";
import { type ComponentType, createElement } from "react";
import { toFumadocsSource } from "fumadocs-mdx/runtime/server";
import { DOCS_SECTION_ID } from "@/components/docs/sections";

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: "/docs",
  plugins: [iconsPlugin(), docsSectionPlugin()],
});

// The pages outside the sections (the docs home, the quick start and the features) form a section of
// their own: wrapped in a root folder, they get a Docs tab like the other sections, and its
// sidebar lists only them, not the other sections next to them
function docsSectionPlugin(): LoaderPlugin {
  return {
    name: "everr:docs-section",
    transformPageTree: {
      root(node) {
        const isSection = (child: PageTree.Node) => child.type === "folder" && Boolean(child.root);
        const docs: PageTree.Folder = {
          $id: DOCS_SECTION_ID,
          type: "folder",
          name: "Docs",
          root: true,
          icon: createElement(House),
          children: node.children.filter((child) => !isSection(child)),
        };
        return { ...node, children: [docs, ...node.children.filter(isSection)] };
      },
    },
  };
}

// Brand logos a page can name in its `icon` frontmatter, as Lucide has none. Listed one by one
// so only these reach the bundle, not the whole Simple Icons set
const BRAND_ICONS: Partial<
  Record<string, ComponentType<{ title?: string; "aria-hidden"?: boolean }>>
> = {
  SiCloudflareworkers,
  SiGithubactions,
  SiJavascript,
  SiLaravel,
  SiPhp,
  SiSupabase,
  SiSymfony,
  SiTanstack,
  SiVercel,
};
const LUCIDE_ICONS: Partial<Record<string, ComponentType>> = icons;

// Resolves `icon` names to Lucide icons or the brand logos above, as Fumadocs' Lucide plugin does
function iconsPlugin(): LoaderPlugin {
  const resolve = <T extends { icon?: unknown }>(node: T): T => {
    if (typeof node.icon !== "string") return node;
    const Brand = BRAND_ICONS[node.icon];
    const Lucide = LUCIDE_ICONS[node.icon];
    if (!Brand && !Lucide) console.warn(`Unknown docs icon: ${node.icon}`);
    // A brand logo carries its name as an SVG title: the item's own name already says it
    const icon = Brand
      ? createElement(Brand, { title: "", "aria-hidden": true })
      : Lucide && createElement(Lucide);
    return { ...node, icon: icon || undefined };
  };
  return {
    name: "everr:icons",
    transformPageTree: { file: resolve, folder: resolve, separator: resolve },
  };
}

export const devlogposts = loader({
  source: toFumadocsSource(devlog, []),
  baseUrl: "/devlog",
});

export const blogposts = loader({
  source: toFumadocsSource(blog, []),
  baseUrl: "/blog",
});

const sitePages = loader({
  source: toFumadocsSource(pages, []),
  baseUrl: "/",
});

// content/pages holds the English pages at its root and translations in a folder per
// language: it/contact.mdx is the Italian /contact
export function getSitePage(slug: string, locale: string) {
  // /it%2Fcontact decodes to the slug "it/contact": only a single segment names a page
  if (slug.includes("/")) return undefined;
  if (locale !== "en") {
    const translated = sitePages.getPage([locale, slug]);
    if (translated) return translated;
  }
  return sitePages.getPage([slug]);
}

export function englishSitePages() {
  return sitePages.getPages().filter((page) => page.slugs.length === 1);
}
