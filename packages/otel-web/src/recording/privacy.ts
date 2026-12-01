import type { record } from "@rrweb/record";
import { NO_CAPTURE } from "../instrumentations/element.js";
import type { RecordingOptions } from "../recording.js";

type RecordOptions = NonNullable<Parameters<typeof record>[0]>;
export type FormElement = Element & { type?: string; value?: string };

/**
 * An element of any realm. rrweb records same-origin iframes, and their nodes
 * come from the window of the iframe, so `instanceof Element` is false for them.
 */
export const isElement = (node: Node | null | undefined): node is FormElement =>
  node?.nodeType === 1;

const MEDIA = 'img,svg,video,object,picture,embed,map,audio,link[rel*="icon"]';
// The attributes that hold text for a person, or a second copy of masked text
// that a machine reads, as content and datetime do. An aria-* key that holds a
// state, a number, or an id is not here: the page can style by it.
const DEFAULT_ATTRIBUTES = [
  "title",
  "placeholder",
  "alt",
  "label",
  "abbr",
  "summary",
  "download",
  "datetime",
  "content",
  "aria-label",
  "aria-description",
  "aria-valuetext",
  "aria-placeholder",
  "aria-roledescription",
  "aria-braille*",
  "data-*",
];
// The data-* keys of component state that UI kits style by, as in Radix and
// shadcn selectors like [data-state=open]. Their values are a small vocabulary,
// and a masked value makes the replay show the wrong state. A boolean key such
// as data-disabled is empty, and a mask keeps it as it is. Only the default
// list keeps these; a key that maskAttributes lists is masked.
const UI_STATE = /^data-(state|side|align|orientation|slot|variant|size|motion|swipe)$/;
// A reference to an element of the page, as in <use href="#icon"> or a
// url(#clip) that rrweb keeps relative. It holds an id, not data.
const LOCAL_REF = /^\s*#[\w:.-]*\s*$/;
const URL_ATTRIBUTES =
  /^(href|xlink:href|src|rr_src|srcset|imagesrcset|data|action|formaction|poster|cite|background|ping)$/;
const URL_LISTS = /^(srcset|imagesrcset)$/;
// The url() shapes rrweb 2.1.7 copies unchanged from a style attribute, a
// stylesheet's _cssText, the text of a style element, and the CSSOM events.
const CSS_URL = /url\((?:(')([^']*)'|(")(.*?)"|([^)]*))\)/gi;
// Where the query or the fragment of a URL in CSS starts: a ? or a #, also
// escaped, as \? or as the hex escapes \3f and \23.
const CSS_CUT = /\\?[?#].*|\\0{0,4}(?:3f|23)(?![\da-f]).*/is;
// image-set() also takes a URL as a plain string, as in image-set("a.png" 1x).
// Its arguments can hold one level of url().
const IMAGE_SET = /image-set\((?:[^()]|\([^()]*\))*\)/gi;
// The input types whose value rrweb hands to maskInputFn when maskAllInputs is
// true. rrweb copies every other value as is: hidden, checkbox, radio, button,
// and the options of a select.
const RRWEB_MASKED =
  /^(color|date|datetime-local|email|month|number|range|search|tel|text|time|url|week|password|textarea|select)$/;

const stars = (text: string) => text.replace(/\S/g, "*");

/**
 * A URL without its query and fragment. A mailto:, tel:, or sms: URL keeps its
 * scheme only. A reference to an element of the page stays whole. The value is
 * one URL, so all that follows the first ? or # goes, a comma or a space too.
 * In a srcset, as rrweb 2.1.7 writes it, each URL ends at a space, at a comma
 * before a space, or at the end.
 */
const stripUrl = (url: string, srcset?: boolean) =>
  LOCAL_REF.test(url)
    ? url
    : url
        .replace(/^\s*(mailto|tel|sms):.*$/is, "$1:")
        .replace(srcset ? /[?#]\S*?(?=,?(\s|$))/g : /[?#].*/s, "");

// The whole capture is one URL, so a comma inside the query goes too.
// A data: URL stays whole: its payload can contain ? and #, and it is the image.
// An unquoted capture can hold quotes, as `url( 'a?b' )` does after rrweb makes
// it absolute. The cut keeps those quotes, so the CSS after it still parses.
const stripCssUrls = (css: string) => stripImageSets(stripUrlFunctions(css));

const stripUrlFunctions = (css: string) =>
  css.replace(
    CSS_URL,
    (
      match,
      q1: string | undefined,
      p1: string | undefined,
      q2: string | undefined,
      p2: string | undefined,
      p3: string | undefined,
    ) => {
      const raw = p1 ?? p2 ?? p3 ?? "";
      if (/^\s*data:/i.test(raw) || LOCAL_REF.test(raw)) return match;
      const quote = q1 ?? q2 ?? "";
      const kept = raw.replace(CSS_CUT, (cut) => cut.replace(/[^'"]/g, ""));
      return `url(${quote}${kept}${quote})`;
    },
  );

// A string inside a url() was cut already, and a second cut changes nothing.
const stripImageSets = (css: string) =>
  css.replace(IMAGE_SET, (set) =>
    set.replace(/(['"])(.*?)\1/gs, (match, quote: string, raw: string) =>
      /^\s*data:/i.test(raw) || LOCAL_REF.test(raw)
        ? match
        : `${quote}${raw.replace(CSS_CUT, "")}${quote}`,
    ),
  );

// A style mutation may be the whole attribute, or rrweb's per-property diff:
// a string, or [value, priority].
const stripStyle = (value: unknown): unknown => {
  if (typeof value === "string") return stripCssUrls(value);
  if (Array.isArray(value))
    return typeof value[0] === "string" ? [stripCssUrls(value[0]), ...value.slice(1)] : value;
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = stripStyle(item);
  return out;
};

/**
 * The rrweb options of the privacy defaults, and the scrub for the parts that
 * rrweb 2.1.7 leaves in the clear: attributes, CSS urls, the value of the inputs
 * that maskInputFn never sees, and the URL of the page.
 */
export function privacy(options: RecordingOptions, nodeOf: (id: number) => Node | null) {
  const element = (id: number): FormElement | null => {
    const node = nodeOf(id);
    return isElement(node) ? node : null;
  };
  const inStyle = (id: number) => nodeOf(id)?.parentElement?.tagName.toLowerCase() === "style";
  const list = (selectors: string[] | undefined, ...markers: string[]) =>
    [...(selectors ?? []), ...markers].filter(Boolean).join(",");
  const unmask = options.unmask?.join(",");
  const masked = list(options.mask, ".everr-mask", "[data-everr-mask]");
  const mask = options.maskFn ?? stars;
  const unmasked = (el: Element | null) => !!unmask && !!el?.closest(unmask);
  const typeOf = (el: FormElement) =>
    el.hasAttribute("data-rr-is-password")
      ? "password"
      : (el.tagName === "INPUT" ? (el.type ?? "text") : el.tagName).toLowerCase();

  const maskInput = (text: string, el: FormElement | null): string => {
    if (el && typeOf(el) === "password") return stars(text);
    if (unmasked(el)) return text;
    if (options.maskAllInputs === false && !el?.closest(masked)) return text;
    return mask(text);
  };
  const maskText = (text: string, el: HTMLElement | null) => (unmasked(el) ? text : mask(text));
  const listed = (patterns: string[], name: string) =>
    patterns.some((pattern) =>
      pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : pattern === name,
    );
  // maskAttributes adds to the defaults. A key that it lists is masked, also a
  // UI state key.
  const maskAttribute = (name: string) =>
    listed(options.maskAttributes ?? [], name) ||
    (!UI_STATE.test(name) && listed(DEFAULT_ATTRIBUTES, name));
  // A value that rrweb did not mask: a type it skips, or an empty current value,
  // for which rrweb keeps the value attribute of the HTML. The value of a data
  // element is one more: it is a second copy of the text. The value of li,
  // meter, and progress is a number that the replay draws, and it stays.
  const rawValue = (el: FormElement | null): el is FormElement =>
    !!el &&
    /^(INPUT|OPTION|BUTTON|SELECT|TEXTAREA|DATA)$/.test(el.tagName) &&
    (!RRWEB_MASKED.test(typeOf(el)) || !el.value);

  const scrubAttributes = (el: FormElement | null, attributes: Record<string, unknown>) => {
    const out = { ...attributes };
    for (const [name, value] of Object.entries(out)) {
      if (typeof value === "string" && name === "value" && rawValue(el)) {
        if (typeOf(el) === "file") delete out.value;
        else out.value = maskInput(value, el);
      } else if (typeof value === "string" && maskAttribute(name) && !unmasked(el))
        out[name] = mask(value);
      else if (typeof value === "string" && URL_ATTRIBUTES.test(name))
        out[name] = stripUrl(value, URL_LISTS.test(name));
      else if (name === "style" || name === "_cssText") out[name] = stripStyle(value);
    }
    return out;
  };

  const ignore = [...(options.ignore ?? []), ".everr-ignore", "[data-everr-ignore]"];
  const rrweb = {
    maskAllInputs: true,
    maskInputFn: (text, el) => maskInput(text, el),
    maskTextFn: (text, el) => maskText(text, el),
    maskTextClass: "everr-mask",
    maskTextSelector: options.maskAllText === false ? masked : "*",
    blockClass: "everr-block",
    blockSelector: list(
      options.block,
      options.blockAllMedia === false ? "" : MEDIA,
      "base",
      "iframe[srcdoc]",
      "[data-everr-block]",
      NO_CAPTURE,
    ),
    ignoreClass: "everr-ignore",
    // rrweb tests the selector on the input itself, so the descendant form
    // makes Ignore cover the inputs inside an element.
    ignoreSelector: [
      ...ignore.flatMap((s) => [`:is(${s})`, `:is(${s}) *`]),
      'input[type="file"]',
    ].join(","),
  } satisfies RecordOptions;

  /** The JSON.stringify replacer of the emit path. It copies, and never changes rrweb's own nodes. */
  function replacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
    if (
      key === "attributes" &&
      typeof this.id === "number" &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- Checked above to be a plain object: the attribute map of an rrweb node or mutation.
      return scrubAttributes(element(this.id), value as Record<string, unknown>);
    // An Input event of a checkbox, a radio, or a hidden input carries the raw value.
    if (
      key === "text" &&
      this.source === 5 &&
      typeof value === "string" &&
      typeof this.id === "number"
    ) {
      const el = element(this.id);
      return rawValue(el) ? maskInput(value, el) : value;
    }
    // The Meta event carries the URL of the page.
    if (key === "href" && typeof value === "string" && "width" in this) return stripUrl(value);
    // The text of a style element, in the snapshot and in a later text mutation.
    if (
      (key === "textContent" || key === "value") &&
      typeof value === "string" &&
      typeof this.id === "number" &&
      inStyle(this.id)
    )
      return stripCssUrls(value);
    // The CSS text of the CSSOM events: a rule that insertRule adds or that an
    // adopted sheet holds, the text of replace() and replaceSync(), and the
    // value that setProperty writes in a rule.
    if (
      typeof value === "string" &&
      (key === "rule" ||
        key === "replace" ||
        key === "replaceSync" ||
        (key === "value" && "property" in this))
    )
      return stripCssUrls(value);
    return value;
  }

  return { rrweb, replacer };
}
