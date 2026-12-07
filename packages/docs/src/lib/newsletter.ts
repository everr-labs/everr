import * as z from "zod";
import type { env } from "@/env";

export type NewsletterConfig = {
  apiKey: string;
  listId: number;
  templateId: number;
  redirectionUrl: string;
};

type NewsletterEnv = Pick<
  typeof env,
  | "BREVO_API_KEY"
  | "BREVO_NEWSLETTER_LIST_ID"
  | "BREVO_NEWSLETTER_DOI_TEMPLATE_ID"
  | "BREVO_NEWSLETTER_REDIRECT_URL"
>;

export function newsletterConfig(source: NewsletterEnv): NewsletterConfig | undefined {
  const {
    BREVO_API_KEY: apiKey,
    BREVO_NEWSLETTER_LIST_ID: listId,
    BREVO_NEWSLETTER_DOI_TEMPLATE_ID: templateId,
    BREVO_NEWSLETTER_REDIRECT_URL: redirectionUrl,
  } = source;
  if (!apiKey || !listId || !templateId || !redirectionUrl) return undefined;
  return { apiKey, listId, templateId, redirectionUrl };
}

export const subscribeInput = z.object({
  email: z.string().max(254),
  // Honeypot: hidden from people, filled in by naive bots.
  website: z.string().optional(),
});

export type SubscribeResult = "subscribed" | "invalid" | "unavailable" | "failed";

const brevoError = z.object({ code: z.string().optional(), message: z.string().optional() });

export async function subscribe(
  input: z.infer<typeof subscribeInput>,
  config: NewsletterConfig | undefined,
  transport: typeof fetch = fetch,
): Promise<SubscribeResult> {
  if (!config) return "unavailable";
  // Bots get the same answer as people, so they learn nothing from it.
  if (input.website) return "subscribed";
  const email = z.email().safeParse(input.email.trim());
  if (!email.success) return "invalid";

  // Brevo emails a confirmation link; the contact joins the list only after clicking it.
  const response = await transport("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "api-key": config.apiKey,
    },
    body: JSON.stringify({
      email: email.data,
      includeListIds: [config.listId],
      templateId: config.templateId,
      redirectionUrl: config.redirectionUrl,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    // Brevo's code and message name the misconfiguration (inactive template, unknown IP).
    const body = brevoError.safeParse(await response.json().catch(() => undefined));
    console.error("newsletter.subscribe failed", {
      status: response.status,
      code: body.data?.code,
      message: body.data?.message,
    });
    return "failed";
  }
  return "subscribed";
}
