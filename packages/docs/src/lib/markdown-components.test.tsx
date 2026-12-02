import { renderToMarkdown } from "fumadocs-core/server";
import { createElement, type ElementType, type ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { docsMarkdownPageOptions } from "./markdown-components";

const { components } = docsMarkdownPageOptions({ name: "Docs", children: [] }).props;

function render(
  tag: keyof typeof components,
  props: Record<string, unknown>,
  ...children: ReactNode[]
) {
  return renderToMarkdown(createElement(components[tag] as ElementType, props, ...children));
}

describe("docs Markdown components", () => {
  it("renders cards as one list of links", async () => {
    const cards = await render(
      "Cards",
      {},
      createElement(
        components.Card as ElementType,
        { title: "Upgrades", href: "/docs/up" },
        "Pin a release.",
      ),
      createElement(components.Card as ElementType, { title: "Email" }, "Send invitations."),
    );
    expect(cards).toBe(
      "- **[Upgrades](/docs/up)**: Pin a release.\n- **Email**: Send invitations.",
    );
  });

  it("renders a callout as a quote under its title", async () => {
    expect(await render("Callout", { title: "Not included" }, "No CI runs.")).toBe(
      "> **Not included**\n>\n> No CI runs.",
    );
  });
});
