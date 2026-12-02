import { type RefObject, useLayoutEffect, useRef } from "react";

type Styles = Record<string, string>;

/**
 * Moves `indicator` under the item of `list` whose `data-glide` is `target`: it glides from item
 * to item, fades in on the spot when it had none, and hides with no target. The indicator sits
 * at the list's left edge and transitions transform, width and opacity in its own CSS.
 *
 * Give the indicator `will-change: transform`: Chrome otherwise moves it on a layer of its own
 * and paints it into the page when it stops, and a translucent fill comes out brighter there,
 * so it visibly brightens as it lands. Where the background behind it is known, make the fill
 * opaque too: a translucent layer still blends differently depending on the layers around it.
 *
 * Placing needs the items' measured boxes, so the server-rendered page has no indicator. Draw the
 * current item's highlight on the item itself until then: the list gets `data-glide-ready` once
 * the indicator has taken over, so the items can drop theirs.
 */
export function useGlide(
  list: RefObject<HTMLElement | null>,
  indicator: RefObject<HTMLElement | null>,
  target: string | null,
) {
  const fresh = useRef(true);

  useLayoutEffect(() => {
    const ul = list.current;
    const el = indicator.current;
    if (!ul || !el) return;
    // Written straight to the element, so it is in place before the browser paints
    const set = (styles: Styles, instant: boolean) => {
      if (!instant) {
        Object.assign(el.style, styles);
        return;
      }
      el.style.transition = "none";
      Object.assign(el.style, styles);
      // Reading layout applies the styles before the transition comes back
      void el.offsetWidth;
      el.style.transition = "";
    };
    const place = (glide: boolean) => {
      const item = target
        ? ul.querySelector<HTMLElement>(`[data-glide="${CSS.escape(target)}"]`)
        : null;
      if (!item) {
        el.style.opacity = "0";
        return;
      }
      const box: Styles = {
        transform: `translateX(${item.offsetLeft}px)`,
        width: `${item.offsetWidth}px`,
      };
      if (el.style.opacity === "1" && glide) {
        set(box, false);
      } else if (fresh.current) {
        // A bar that just mounted (the docs and the other pages draw theirs apart) shows the
        // indicator in place: fading in would read as a flicker between pages
        set({ ...box, opacity: "1" }, true);
      } else {
        // Arriving from nowhere it fades in on the spot: only an indicator already on screen glides
        set(box, true);
        el.style.opacity = "1";
      }
    };
    place(true);
    fresh.current = false;
    ul.dataset.glideReady = "";
    // Item widths change when the font arrives. Observing reports once straight away: skip that one
    let first = true;
    const ro = new ResizeObserver(() => {
      if (!first) place(false);
      first = false;
    });
    ro.observe(ul);
    return () => ro.disconnect();
  }, [list, indicator, target]);
}
