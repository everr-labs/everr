import { cn } from "@everr/ui/lib/utils";
import type { DocsLayoutProps } from "fumadocs-ui/layouts/notebook";
import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import type { ComponentProps, CSSProperties } from "react";
import { DocsHeader, SectionMenu } from "@/components/docs/section-tabs";
import { sectionAccent } from "@/components/docs/sections";
import { sidebarComponents } from "@/components/docs/sidebar";
import { SiteHeader } from "@/components/site-header";

type DocsLayoutOptions = Omit<BaseLayoutProps, "nav"> &
  Pick<DocsLayoutProps, "nav" | "containerProps" | "sidebar" | "tabs" | "slots">;

// The docs bar (DocsHeader), the layout's only header: the site header stays out of the docs
const docsHeaderHeight = "3.5rem";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      component: <SiteHeader />,
    },
    themeSwitch: {
      enabled: false,
    },
  };
}

export function docsOptions(url = "/docs"): DocsLayoutOptions {
  const options = baseOptions();

  const containerStyle: CSSProperties & Record<`--${string}`, string | number | undefined> = {
    // The layout fills the window and never scrolls: the sidebar and the
    // page panel (ShellPanel) each scroll on their own, as in the app
    "--fd-banner-height": "0px",
    "--fd-docs-height": "100dvh",
    height: "100dvh",
    // The app's columns: the sidebar, then the page panel to the window's edge. Fumadocs
    // centers the page between two gutters instead; the panel does its own centering.
    gridTemplate: `"header header" auto "sidebar panel" minmax(0, 1fr) / var(--fd-sidebar-col) minmax(0, 1fr)`,
    overflow: "hidden",
    "--fd-header-height": docsHeaderHeight,
  };

  return {
    ...options,
    // The site header already sits above the docs layout: the docs layout keeps its own nav
    nav: { ...options.nav, component: undefined, mode: "top" },
    searchToggle: {
      ...options.searchToggle,
      enabled: false,
    },
    // The section tabs live in the docs bar (DocsHeader), not in the sidebar
    tabs: false,
    sidebar: {
      collapsible: false,
      components: sidebarComponents,
      banner: SectionMenu,
    },
    containerProps: {
      style: containerStyle,
      // The app shell's frame: shell color around a lighter page panel (ShellPanel), which
      // only exists from md up, so smaller screens keep the page color throughout
      className: cn(sectionAccent(url), "bg-background md:bg-sidebar"),
    },
    slots: {
      ...options.slots,
      navTitle: DocsSidebarNavTitle,
      header: DocsHeader,
    },
  };
}

function DocsSidebarNavTitle(_props: ComponentProps<"a">) {
  return null;
}
