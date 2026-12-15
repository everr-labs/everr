import browserCollections from "fumadocs-mdx:collections/browser";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { flattenTree } from "fumadocs-core/page-tree";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { DocsLayout } from "fumadocs-ui/layouts/notebook";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
} from "fumadocs-ui/layouts/notebook/page";
import { Suspense } from "react";
import { z } from "zod";
import { DocsHero, HomeTreeContext } from "@/components/docs/home";
import { getDocsMdxComponents } from "@/components/docs/mdx";
import { PageMeta } from "@/components/docs/page-meta";
import { ShellPanel } from "@/components/docs/sidebar";
import { type TutorialStep, TutorialSteps } from "@/components/docs/tutorial-steps";
import { SITE_URL } from "@/constants";
import { docsOptions } from "@/lib/layout.shared";
import { seoHead } from "@/lib/page-head";
import { source } from "@/lib/source";

export const Route = createFileRoute("/docs/$")({
  component: Page,
  loader: async ({ params }) => {
    const slugs = params._splat?.split("/") ?? [];
    const data = await serverLoader({ data: slugs });
    await clientLoader.preload(data.path);
    return data;
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const head = seoHead({
      path: loaderData.url,
      title: loaderData.isIndex ? "Everr Docs" : `${loaderData.title} - Everr Docs`,
      description: loaderData.description,
      image: `${SITE_URL}/api/og${loaderData.url}`,
    });
    return {
      ...head,
      meta: [
        ...head.meta,
        { property: "og:image:alt", content: loaderData.description ?? loaderData.title },
      ],
    };
  },
});

const serverLoader = createServerFn({
  method: "GET",
})
  .validator(z.array(z.string()))
  .handler(async ({ data: slugs }) => {
    const page = source.getPage(slugs);
    if (!page) throw notFound();

    const tree = source.getPageTree();
    return {
      path: page.path,
      url: page.url,
      isIndex: page.slugs.length === 0,
      title: page.data.title,
      description: page.data.description,
      tutorial: page.data.layout === "tutorial" ? tutorialSteps(tree) : undefined,
      pageTree: await source.serializePageTree(tree),
    };
  });

// The tutorial is every page marked `layout: tutorial`, in sidebar order
function tutorialSteps(tree: ReturnType<typeof source.getPageTree>): TutorialStep[] {
  const byUrl = new Map(source.getPages().map((page) => [page.url, page]));
  return flattenTree(tree.children).flatMap((item) => {
    const page = byUrl.get(item.url);
    return page?.data.layout === "tutorial" ? [{ url: page.url, title: page.data.title }] : [];
  });
}

function tutorialItem(step: TutorialStep | undefined) {
  return step && { name: step.title, url: step.url };
}

type PageProps = { url: string; tutorial?: TutorialStep[] };

const clientLoader = browserCollections.docs.createClientLoader({
  component({ toc, frontmatter, default: MDX }, { url, tutorial }: PageProps) {
    const components = getDocsMdxComponents();
    const { layout } = frontmatter;

    // The docs home is a landing: a hero, then the page full width, without a table of contents
    if (layout === "home") {
      return (
        <DocsPage full toc={[]} footer={{ enabled: false }} breadcrumb={{ enabled: false }}>
          <DocsHero
            title={frontmatter.heading ?? frontmatter.title}
            description={frontmatter.description}
          />
          <DocsBody className="[&_h2]:mt-16 [&_h2]:text-2xl [&_h2]:tracking-tight">
            <MDX components={components} />
          </DocsBody>
        </DocsPage>
      );
    }

    if (layout === "hub") {
      return (
        <DocsPage full toc={[]} footer={{ enabled: false }}>
          <header className="flex flex-col gap-3 border-b pb-8">
            <DocsTitle className="text-4xl tracking-tight">{frontmatter.title}</DocsTitle>
            <DocsDescription className="mb-0 max-w-2xl text-lg">
              {frontmatter.description}
            </DocsDescription>
          </header>
          <DocsBody>
            <MDX components={components} />
          </DocsBody>
        </DocsPage>
      );
    }

    const step = tutorial?.findIndex((s) => s.url === url) ?? -1;
    const steps = tutorial && step >= 0 && <TutorialSteps steps={tutorial} current={step} />;
    // The tutorial's parts lead to each other, not on into the rest of the docs
    const footer =
      tutorial && step >= 0
        ? {
            items: {
              previous: tutorialItem(tutorial[step - 1]),
              next: tutorialItem(tutorial[step + 1]),
            },
          }
        : {};
    return (
      <DocsPage
        toc={toc}
        tableOfContent={{ style: layout === "reference" ? "clerk" : "normal", header: steps }}
        tableOfContentPopover={{ header: steps }}
        footer={footer}
        // The parts above the table of contents already name the quick start
        breadcrumb={{ enabled: step < 0 }}
      >
        {layout === "reference" && (
          <p className="text-xs font-medium tracking-wide text-(--nav-accent) uppercase">
            Reference
          </p>
        )}
        <DocsTitle>{frontmatter.title}</DocsTitle>
        <DocsDescription className="mb-0">{frontmatter.description}</DocsDescription>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-6">
          <PageMeta availability={frontmatter.availability} signals={frontmatter.signals} />
          <MarkdownCopyButton markdownUrl={`${url}.md`} />
        </div>
        <DocsBody>
          <MDX components={components} />
        </DocsBody>
      </DocsPage>
    );
  },
});

function Page() {
  const data = useFumadocsLoader(Route.useLoaderData());
  const content = clientLoader.useContent(data.path, { url: data.url, tutorial: data.tutorial });

  return (
    <DocsLayout {...docsOptions(data.url)} tree={data.pageTree}>
      {/* Keyed by page, so a new page starts at the top of the panel's own scroll */}
      <ShellPanel key={data.path}>
        <HomeTreeContext value={data.pageTree}>
          <Suspense>{content}</Suspense>
        </HomeTreeContext>
      </ShellPanel>
    </DocsLayout>
  );
}
