import { readFileSync } from "node:fs";
import { remarkMdxMermaid } from "fumadocs-core/mdx-plugins";
import { applyMdxPreset, defineConfig, defineDocs, defineCollections } from "fumadocs-mdx/config";
import { z } from "zod";
import { checkBlogContent } from "./src/lib/blog-check";

// The languages come from the inlang project: the paraglide runtime is compiled after this runs
const { baseLocale, locales } = z
  .object({ baseLocale: z.string(), locales: z.array(z.string()) })
  .parse(JSON.parse(readFileSync("project.inlang/settings.json", "utf8")));
checkBlogContent("content/blog", locales, baseLocale);

/** @expected-unused — read by fumadocs build pipeline, not by TS imports. */
export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    postprocess: {
      // Rendered to Markdown with the components in src/lib/markdown-components.tsx
      includeProcessedMarkdown: true,
    },
    // Fumadocs' page fields we use, from our own zod: extending its frontmatterSchema mixes in the
    // zod copy fumadocs-mdx depends on, and TypeScript runs out of memory comparing the two
    schema: z.object({
      title: z.string(),
      // The page's own heading, where it differs from the sidebar title
      heading: z.string().optional(),
      description: z.string().optional(),
      icon: z.string().optional(),
      // Picks the page frame: the docs home, hub pages (card grids without a table of contents),
      // the quick start's parts (linked to each other), and reference pages
      layout: z.enum(["home", "guide", "hub", "tutorial", "reference"]).default("guide"),
      // Where the page applies, shown as pills under the title
      availability: z.array(z.enum(["cloud", "self-hosted", "local"])).optional(),
      // What an integration sends
      signals: z.array(z.enum(["traces", "logs", "metrics", "errors", "profiles"])).optional(),
    }),
  },
});

/** @expected-unused — read by fumadocs build pipeline, not by TS imports. */
export const devlog = defineCollections({
  type: "doc",
  dir: "content/devlog",
  postprocess: {
    includeProcessedMarkdown: true,
  },
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.string().date(),
    author: z.string().optional(),
    draft: z.boolean().optional(),
    commits: z.number().optional(),
    prs: z.number().optional(),
    additions: z.number().optional(),
    deletions: z.number().optional(),
  }),
});

/** @expected-unused — read by fumadocs build pipeline, not by TS imports. */
export const blog = defineCollections({
  type: "doc",
  dir: "content/blog",
  postprocess: {
    includeProcessedMarkdown: true,
  },
  // Turns ```mermaid blocks into <Mermaid chart="..." />, which src/components/mermaid.tsx renders
  mdxOptions: applyMdxPreset({ remarkPlugins: (plugins) => [...plugins, remarkMdxMermaid] }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.string().date(),
    updated: z.string().date().optional(),
    author: z.string().optional(),
    draft: z.boolean().optional(),
  }),
});

/** @expected-unused — read by fumadocs build pipeline, not by TS imports. */
export const pages = defineCollections({
  type: "doc",
  dir: "content/pages",
  postprocess: {
    includeProcessedMarkdown: true,
  },
  schema: z.object({
    title: z.string(),
    description: z.string(),
  }),
});

/** @expected-unused — read by fumadocs build pipeline, not by TS imports. */
export default defineConfig();
