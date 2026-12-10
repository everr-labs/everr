import type * as PageTree from "fumadocs-core/page-tree";
import { asMarkdown, md } from "fumadocs-core/server";
import type { ReactNode } from "react";
import { INTEGRATIONS } from "@/components/docs/integrations";
import { docsSections, sectionPages } from "@/components/docs/sections";
import { ROUTES } from "@/components/docs/signal-flow";

// The Markdown form of the MDX components, for the `.md` pages and llms.txt. Each one calls
// asMarkdown() to opt in; a component left out comes out as its JSX tag.

type Children = { children?: ReactNode };

/** Markdown of a children tree, without the blank lines around it */
async function text(children: ReactNode) {
  return (await md`${children}`).trim();
}

const block = (markdown: string) => `${markdown.trim()}\n\n`;

/** A page tree label as text: page and section names come from titles, so they are strings */
const label = (node: ReactNode) => (typeof node === "string" ? node : "");

function Passthrough({ children }: Children) {
  asMarkdown();
  return children;
}

async function Card({ title, href, children }: Children & { title: string; href?: string }) {
  asMarkdown();
  const label = href ? `[${title}](${href})` : title;
  const body = await text(children);
  return `${body ? `- **${label}**: ${body}` : `- **${label}**`}\n`;
}

// The cards as one list: MDX puts line breaks between the cards, which would loosen it
async function Cards({ children }: Children) {
  asMarkdown();
  return block((await text(children)).replace(/\n\s*\n(?=- )/g, "\n"));
}

async function Callout({ title, children }: Children & { title?: string }) {
  asMarkdown();
  const body = await text(children);
  return md.linePrefix("> ")`${title ? `**${title}**\n\n` : ""}${body}`;
}

async function Step({ children }: Children) {
  asMarkdown();
  return block(await text(children));
}

async function FeatureCard({
  title,
  description,
  badge,
  links,
}: {
  title: string;
  description: string;
  badge?: string;
  links: { label: string; href: string }[];
}) {
  asMarkdown();
  const list = links.map((link) => `- [${link.label}](${link.href})`).join("\n");
  return block(`## ${title}${badge ? ` (${badge})` : ""}\n\n${description}\n\n${list}`);
}

async function FlowStep({
  title,
  command,
  children,
}: Children & { title: string; command: string }) {
  asMarkdown();
  return block(`### ${title}\n\n${await text(children)}\n\n\`\`\`sh\n${command}\n\`\`\``);
}

function IntegrationGrid() {
  asMarkdown();
  return block(
    INTEGRATIONS.map(({ name, summary, href }) =>
      href ? `- [${name}](${href}): ${summary}` : `- ${name} (coming soon): ${summary}`,
    ).join("\n"),
  );
}

function SignalFlow() {
  asMarkdown();
  const node = ({ title, detail }: { title: string; detail: string }) => `${title} (${detail})`;
  return block(
    ROUTES.map((route) => `- ${node(route.from)} → ${route.via} → ${node(route.to)}`).join("\n"),
  );
}

/**
 * `getPage()` options that render a docs page's Markdown with these components. The home's
 * section list reads `tree`.
 */
export function docsMarkdownPageOptions(tree: PageTree.Root) {
  return { props: { components: markdownComponents(tree) } };
}

function markdownComponents(tree: PageTree.Root) {
  function SectionPanels() {
    asMarkdown();
    return block(
      docsSections(tree)
        .map((section) => {
          const { url, pages } = sectionPages(section);
          const list = pages.map((page) => `- [${label(page.name)}](${page.url})`).join("\n");
          const about = section.description ? `\n\n${label(section.description)}` : "";
          return `### [${label(section.name)}](${url})${about}\n\n${list}`;
        })
        .join("\n\n"),
    );
  }

  return {
    Callout,
    Card,
    Cards,
    FeatureCard,
    FeatureGrid: Passthrough,
    Flow: Passthrough,
    FlowStep,
    IntegrationGrid,
    Lead: Passthrough,
    Pillar: Card,
    Pillars: Cards,
    SectionPanels,
    SignalFlow,
    Step,
    Steps: Passthrough,
  };
}
