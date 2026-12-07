import { describe, expect, it, vi } from "vite-plus/test";
import { readNewsletterConfig, subscribe } from "./newsletter";

const config = readNewsletterConfig({
  BREVO_API_KEY: "test-key",
  BREVO_NEWSLETTER_LIST_ID: "7",
  BREVO_NEWSLETTER_DOI_TEMPLATE_ID: "3",
  BREVO_NEWSLETTER_REDIRECT_URL: "https://everr.dev/",
});

describe("subscribe", () => {
  it("asks Brevo to send a double opt-in email for the newsletter list", async () => {
    const transport = vi.fn(async () => new Response(null, { status: 201 }));

    const result = await subscribe({ email: "ada@example.com" }, config, transport);

    expect(result).toBe("subscribed");
    const [url, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.brevo.com/v3/contacts/doubleOptinConfirmation");
    expect(JSON.parse(init.body as string)).toEqual({
      email: "ada@example.com",
      includeListIds: [7],
      templateId: 3,
      redirectionUrl: "https://everr.dev/",
    });
  });

  it("rejects an invalid email without calling Brevo", async () => {
    const transport = vi.fn<typeof fetch>();

    const result = await subscribe({ email: "not-an-email" }, config, transport);

    expect(result).toBe("invalid");
    expect(transport).not.toHaveBeenCalled();
  });

  it("answers a filled honeypot like a sign-up without calling Brevo", async () => {
    const transport = vi.fn<typeof fetch>();

    const result = await subscribe(
      { email: "bot@example.com", website: "spam" },
      config,
      transport,
    );

    expect(result).toBe("subscribed");
    expect(transport).not.toHaveBeenCalled();
  });

  it("reports unavailable when Brevo is not configured", async () => {
    expect(await subscribe({ email: "ada@example.com" }, undefined)).toBe("unavailable");
  });

  it("reports a failure when Brevo rejects the request", async () => {
    const transport = vi.fn(async () =>
      Response.json({ code: "invalid_parameter" }, { status: 400 }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await subscribe({ email: "ada@example.com" }, config, transport)).toBe("failed");
  });
});
