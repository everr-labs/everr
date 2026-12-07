import { type Attributes, trace } from "@opentelemetry/api";
import { logs, SeverityNumber } from "@opentelemetry/api-logs";
import { createServerFn } from "@tanstack/react-start";
import * as z from "zod";
import { env } from "@/env";

const brevoError = z.object({ code: z.string().optional() });

type Outcome = "subscribed" | "invalid" | "unavailable" | "failed";

const severity: Record<Outcome, [SeverityNumber, string]> = {
  subscribed: [SeverityNumber.INFO, "INFO"],
  invalid: [SeverityNumber.INFO, "INFO"],
  unavailable: [SeverityNumber.WARN, "WARN"],
  failed: [SeverityNumber.ERROR, "ERROR"],
};

// One log record per attempt, never with the address.
function report(outcome: Outcome, extra: Attributes = {}): Outcome {
  trace.getActiveSpan()?.setAttribute("everr.newsletter.outcome", outcome);
  const attributes = { "everr.newsletter.outcome": outcome, ...extra };
  const [severityNumber, severityText] = severity[outcome];
  logs.getLogger("everr-docs.newsletter").emit({
    eventName: "everr.newsletter.subscribe",
    body: `Newsletter sign-up ${outcome}`,
    severityNumber,
    severityText,
    attributes,
  });
  return outcome;
}

export const subscribeToNewsletter = createServerFn({ method: "POST" })
  .validator(
    z.object({
      email: z.string().max(254),
      // Honeypot: hidden from people, filled in by naive bots.
      website: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<Outcome> => {
    const apiKey = env.BREVO_API_KEY;
    const listId = env.BREVO_NEWSLETTER_LIST_ID;
    const templateId = env.BREVO_NEWSLETTER_DOI_TEMPLATE_ID;
    const redirectionUrl = env.BREVO_NEWSLETTER_REDIRECT_URL;
    if (!apiKey || !listId || !templateId || !redirectionUrl) return report("unavailable");
    // Bots get the same answer as people, so they learn nothing from it.
    if (data.website) return report("subscribed", { "everr.newsletter.honeypot": true });
    const email = z.email().safeParse(data.email.trim());
    if (!email.success) return report("invalid");

    // Brevo emails a confirmation link; the contact joins the list only after clicking it.
    let response: Response;
    try {
      response = await fetch("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "api-key": apiKey,
        },
        body: JSON.stringify({
          email: email.data,
          includeListIds: [listId],
          templateId,
          redirectionUrl,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      return report("failed", { "error.type": error instanceof Error ? error.name : "unknown" });
    }
    if (response.ok) return report("subscribed");

    // Brevo's code names the misconfiguration (inactive template, unknown IP). Its
    // message is left out: it can quote the address.
    const body = brevoError.safeParse(await response.json().catch(() => undefined));
    return report("failed", {
      "http.response.status_code": response.status,
      ...(body.data?.code ? { "brevo.error.code": body.data.code } : {}),
    });
  });
