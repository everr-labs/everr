import { getAttributes } from "../state/attributes.js";
import { routePattern } from "../state/route.js";
import {
  type CurrentPage,
  type PageContext,
  sessionId,
  userAttributes,
  visitorId,
} from "../state/session.js";
import type { AttrValue } from "./emitter.js";

// The context envelope. The SDK writes it on EACH record that it sends, the
// analytics records and the error records. Thus a query can divide each signal
// by page, and it can connect the signals by session. The attribute names agree
// with the OTel semconv when a convention exists. The other names have the
// `everr.` prefix.

const pageUrls = new Map<string, string>();

/** The URL of a page that a record named in `everr.page_view.id`. */
export const pageUrl = (pageViewId: string): string | undefined => pageUrls.get(pageViewId);

/**
 * The envelope keys for one page. A signal can move a record to a different
 * page, and it uses these keys. For example, page_leave replaces the envelope
 * with the context of the page that the user leaves.
 */
export function pageAttrs(page: PageContext): Record<string, string | null | undefined> {
  // The emitter reads the URL back in the same call, for a record that gets no
  // route here, so a short list of the pages named last is enough. A page that
  // a signal keeps for a long time (INP) comes back to the front here.
  pageUrls.delete(page.pageViewId);
  pageUrls.set(page.pageViewId, page.url);
  if (pageUrls.size > 8) pageUrls.delete(pageUrls.keys().next().value ?? "");
  return {
    "everr.page_view.id": page.pageViewId,
    "url.full": page.url,
    "url.path": page.path,
    // The code finds this from the URL of this page. Thus a leave record that
    // moves to the previous page carries the pattern of that page, and not the
    // pattern of the current page.
    "everr.route.pattern": routePattern(page.url),
    "everr.referrer.url": page.referrer,
  };
}

// The code reads the current module data for each record. That data is the
// session, the visitor, the route, the ambient set of setAttributes, and the
// user.* keys from identify(). The visitor and the user.* keys are absent while
// the mode is anonymized. Thus a change applies to the next event. The
// page context belongs to one client. The resource attributes in client.ts now
// carry the attribution, because it also does not change during the life of the
// client.
export function createEnvelope(
  current: CurrentPage,
): (session?: string) => Record<string, AttrValue | null | undefined> {
  // A record that names its session, a recording Segment for example, skips
  // sessionId(). Thus it neither counts as activity nor moves the session.
  return (session) => ({
    "session.id": session ?? sessionId(),
    "everr.visitor.id": visitorId(),
    ...pageAttrs(current()),
    ...getAttributes(),
    ...userAttributes(),
  });
}
