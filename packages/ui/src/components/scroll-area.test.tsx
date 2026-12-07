import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ScrollArea, ScrollAreaScroller } from "./scroll-area";

// jsdom lays nothing out, so every element measures 0x0 and Base UI reads the
// scroll area as having nothing to scroll. Scrollbars only mount for an axis
// that overflows, so the size has to be faked for them to appear at all.
const sizeKeys = ["clientHeight", "clientWidth", "scrollHeight", "scrollWidth"] as const;

function overflowBothAxes() {
  for (const key of sizeKeys) {
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get() {
        return key.startsWith("scroll") ? 500 : 100;
      },
    });
  }
}

afterEach(() => {
  for (const key of sizeKeys) {
    delete (HTMLElement.prototype as Partial<HTMLElement>)[key];
  }
});

describe("ScrollArea", () => {
  it("renders its children in the viewport and forwards the viewport ref, viewport props and render element", () => {
    let viewport: HTMLDivElement | null = null;
    render(
      <ScrollArea
        render={<main />}
        viewportRef={(node) => {
          viewport = node;
        }}
        viewportProps={{ "data-scroll-to-top": "" }}
      >
        <p>span attributes</p>
      </ScrollArea>,
    );
    const child = screen.getByText("span attributes");
    expect(child.closest("[data-slot='scroll-area-viewport']")).toBe(viewport);
    expect(viewport).toHaveAttribute("data-slot", "scroll-area-viewport");
    expect(viewport).toHaveAttribute("data-scroll-to-top", "");
    // The landmark of a semantic render element is kept.
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("renders only the vertical scrollbar by default", async () => {
    overflowBothAxes();
    const { container } = render(
      <ScrollArea>
        <p>content</p>
      </ScrollArea>,
    );
    await waitFor(() => {
      const bars = container.querySelectorAll("[data-slot='scroll-area-scrollbar']");
      expect(bars).toHaveLength(1);
      expect(bars[0]).toHaveAttribute("data-orientation", "vertical");
    });
  });

  it("clips the axis it does not scroll", () => {
    const { container } = render(
      <>
        <ScrollArea>
          <p>vertical</p>
        </ScrollArea>
        <ScrollArea orientation="horizontal">
          <p>horizontal</p>
        </ScrollArea>
        <ScrollArea orientation="both">
          <p>both</p>
        </ScrollArea>
      </>,
    );
    const [v, h, b] = Array.from(
      container.querySelectorAll<HTMLElement>("[data-slot='scroll-area-viewport']"),
    );
    expect(v?.style.overflowX).toBe("hidden");
    expect(v?.style.overflowY).toBe("scroll");
    expect(h?.style.overflowY).toBe("hidden");
    expect(h?.style.overflowX).toBe("scroll");
    expect(b?.style.overflowX).toBe("scroll");
    expect(b?.style.overflowY).toBe("scroll");
  });

  it("renders both scrollbars when orientation is both", async () => {
    overflowBothAxes();
    const { container } = render(
      <ScrollArea orientation="both">
        <p>content</p>
      </ScrollArea>,
    );
    await waitFor(() =>
      expect(container.querySelectorAll("[data-slot='scroll-area-scrollbar']")).toHaveLength(2),
    );
  });

  it("renders no scrollbar for an axis with nothing to scroll", async () => {
    const { container } = render(
      <ScrollArea orientation="both">
        <p>content</p>
      </ScrollArea>,
    );
    await waitFor(() =>
      expect(container.querySelectorAll("[data-slot='scroll-area-scrollbar']")).toHaveLength(0),
    );
  });
});

describe("ScrollAreaScroller", () => {
  it("puts the ref and the virtuoso attributes on the viewport, and sizes and scrolls through the root", () => {
    let scroller: HTMLDivElement | null = null;
    const { container } = render(
      <ScrollAreaScroller
        ref={(node) => {
          scroller = node;
        }}
        className="h-full"
        data-virtuoso-scroller
        tabIndex={0}
        style={{ position: "relative", overflowY: "auto" }}
      >
        <p>rows</p>
      </ScrollAreaScroller>,
    );
    expect(scroller).toHaveAttribute("data-slot", "scroll-area-viewport");
    expect(scroller).toHaveAttribute("data-virtuoso-scroller");
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(scroller).toHaveStyle({ position: "relative" });
    // The scroll area owns the overflow of the viewport.
    const viewport = container.querySelector<HTMLDivElement>("[data-slot='scroll-area-viewport']");
    expect(viewport?.style.overflowY).toBe("scroll");
    // className sizes the root, not the viewport.
    expect(container.querySelector("[data-slot='scroll-area']")).toHaveClass("h-full");
    expect(scroller).not.toHaveClass("h-full");
  });
});
