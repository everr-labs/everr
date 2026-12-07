import { describe, expect, it, vi } from "vite-plus/test";
import { handleNewsletterSubscribe, readNewsletterConfig } from "./newsletter";

const config = readNewsletterConfig({
  BREVO_API_KEY: "test-key",
  BREVO_NEWSLETTER_LIST_ID: "7",
  BREVO_NEWSLETTER_DOI_TEMPLATE_ID: "3",
  BREVO_NEWSLETTER_REDIRECT_URL: "https://everr.dev/",
});

function post(body: unknown) {
  return new Request("https://everr.dev/api/newsletter", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("handleNewsletterSubscribe", () => {
  it("asks Brevo to send a double opt-in email for the newsletter list", async () => {
    const transport = vi.fn(async () => new Response(null, { status: 201 }));

    const response = await handleNewsletterSubscribe(
      post({ email: "ada@example.com" }),
      config,
      transport,
    );

    expect(response.status).toBe(204);
    const [url, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.brevo.com/v3/contacts/doubleOptinConfirmation");
    expect(JSON.parse(init.body as string)).toEqual({
      email: "ada@example.com",
      includeListIds: [7],
      templateId: 3,
      redirectionUrl: "https://everr.dev/",
    });
  });

  it.each([
    ["an invalid email", { email: "not-an-email" }],
    ["a filled honeypot", { email: "bot@example.com", website: "spam" }],
  ])("rejects %s without calling Brevo", async (_, body) => {
    const transport = vi.fn<typeof fetch>();

    const response = await handleNewsletterSubscribe(post(body), config, transport);

    expect(response.status).toBe(400);
    expect(transport).not.toHaveBeenCalled();
  });

  it("reports unavailable when Brevo is not configured", async () => {
    const response = await handleNewsletterSubscribe(post({ email: "ada@example.com" }), undefined);

    expect(response.status).toBe(503);
  });

  it("reports an upstream failure when Brevo rejects the request", async () => {
    const transport = vi.fn(async () => new Response("{}", { status: 400 }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await handleNewsletterSubscribe(
      post({ email: "ada@example.com" }),
      config,
      transport,
    );

    expect(response.status).toBe(502);
  });
});
