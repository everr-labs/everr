import * as z from "zod";

export type NewsletterConfig = {
  apiKey: string;
  listId: number;
  templateId: number;
  redirectionUrl: string;
};

export function readNewsletterConfig(
  source: Record<string, string | undefined> = process.env,
): NewsletterConfig | undefined {
  const apiKey = source.BREVO_API_KEY?.trim();
  const listId = Number(source.BREVO_NEWSLETTER_LIST_ID);
  const templateId = Number(source.BREVO_NEWSLETTER_DOI_TEMPLATE_ID);
  const redirectionUrl = source.BREVO_NEWSLETTER_REDIRECT_URL?.trim();
  if (!apiKey || !redirectionUrl || !Number.isInteger(listId) || !Number.isInteger(templateId)) {
    return undefined;
  }
  return { apiKey, listId, templateId, redirectionUrl };
}

const subscribeRequest = z.object({
  email: z.email().max(254),
  // Honeypot: hidden from people, filled in by naive bots.
  website: z.string().max(0).optional(),
});

const brevoError = z.object({ code: z.string().optional(), message: z.string().optional() });

export async function handleNewsletterSubscribe(
  request: Request,
  config: NewsletterConfig | undefined,
  transport: typeof fetch = fetch,
): Promise<Response> {
  if (!config) return Response.json({ error: "unavailable" }, { status: 503 });

  const parsed = subscribeRequest.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return Response.json({ error: "invalid_email" }, { status: 400 });

  // Brevo emails a confirmation link; the contact joins the list only after clicking it.
  const response = await transport("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "api-key": config.apiKey,
    },
    body: JSON.stringify({
      email: parsed.data.email,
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
    return Response.json({ error: "upstream" }, { status: 502 });
  }
  return new Response(null, { status: 204 });
}
