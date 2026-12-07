import { createServerFn } from "@tanstack/react-start";
import * as z from "zod";
import { env } from "@/env";

const brevoError = z.object({ code: z.string().optional(), message: z.string().optional() });

export const subscribeToNewsletter = createServerFn({ method: "POST" })
  .validator(
    z.object({
      email: z.string().max(254),
      // Honeypot: hidden from people, filled in by naive bots.
      website: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<"subscribed" | "invalid" | "unavailable" | "failed"> => {
    const apiKey = env.BREVO_API_KEY;
    const listId = env.BREVO_NEWSLETTER_LIST_ID;
    const templateId = env.BREVO_NEWSLETTER_DOI_TEMPLATE_ID;
    const redirectionUrl = env.BREVO_NEWSLETTER_REDIRECT_URL;
    if (!apiKey || !listId || !templateId || !redirectionUrl) return "unavailable";
    // Bots get the same answer as people, so they learn nothing from it.
    if (data.website) return "subscribed";
    const email = z.email().safeParse(data.email.trim());
    if (!email.success) return "invalid";

    // Brevo emails a confirmation link; the contact joins the list only after clicking it.
    const response = await fetch("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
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
    if (response.ok) return "subscribed";

    // Brevo's code and message name the misconfiguration (inactive template, unknown IP).
    const body = brevoError.safeParse(await response.json().catch(() => undefined));
    console.error("newsletter.subscribe failed", {
      status: response.status,
      code: body.data?.code,
      message: body.data?.message,
    });
    return "failed";
  });
