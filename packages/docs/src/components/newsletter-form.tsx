import { cn } from "@everr/ui/lib/utils";
import { ArrowRight, Check } from "lucide-react";
import { type FormEvent, useState } from "react";
import { subscribeToNewsletter } from "@/lib/newsletter";
import { m } from "@/paraglide/messages";

type Status = "idle" | "pending" | "success" | "invalid" | "error";

export function NewsletterForm() {
  const [status, setStatus] = useState<Status>("idle");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void subscribe(new FormData(event.currentTarget));
  }

  async function subscribe(form: FormData) {
    setStatus("pending");
    try {
      const result = await subscribeToNewsletter({
        data: { email: textField(form, "email"), website: textField(form, "website") },
      });
      setStatus(result === "subscribed" ? "success" : result === "invalid" ? "invalid" : "error");
    } catch {
      setStatus("error");
    }
  }

  const done = status === "success";

  const message =
    status === "invalid"
      ? m.footer_newsletter_invalid()
      : status === "error"
        ? m.footer_newsletter_error()
        : undefined;

  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-sm md:mx-0">
      <div
        className={cn(
          "flex items-center rounded-full border py-1 pr-1 pl-4 transition-colors duration-300 motion-reduce:transition-none",
          done ? "border-emerald-500" : "border-fd-border focus-within:border-foreground/40",
        )}
      >
        <label htmlFor="newsletter-email" className="sr-only">
          {m.footer_newsletter_email_label()}
        </label>
        <input
          id="newsletter-email"
          name="email"
          type="email"
          required
          autoComplete="email"
          readOnly={status === "pending" || done}
          placeholder={m.footer_newsletter_placeholder()}
          aria-invalid={status === "invalid" || undefined}
          aria-describedby={message ? "newsletter-message" : undefined}
          className="min-w-0 flex-1 bg-transparent text-sm read-only:caret-transparent text-foreground placeholder:text-fd-muted-foreground focus:outline-none"
        />
        {/* Honeypot: off-screen and skipped by keyboard and assistive tech */}
        <input
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="absolute -left-[9999px] size-px opacity-0"
        />
        <button
          type="submit"
          disabled={status === "pending" || done}
          aria-label={
            done
              ? m.footer_newsletter_done()
              : status === "pending"
                ? m.footer_newsletter_pending()
                : m.footer_newsletter_cta()
          }
          className={cn(
            "inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none",
            done
              ? "bg-emerald-500 text-white"
              : "bg-foreground/10 text-foreground hover:bg-foreground/20 disabled:opacity-50",
          )}
        >
          {done ? (
            <Check
              aria-hidden="true"
              strokeWidth={3}
              className="size-4 animate-[pop_0.5s_var(--ease-out-expo)_both]"
            />
          ) : (
            <ArrowRight aria-hidden="true" className="size-4" />
          )}
        </button>
      </div>
      {message ? (
        <p id="newsletter-message" role="alert" className="mt-2 text-sm text-destructive">
          {message}
        </p>
      ) : null}
      {done ? (
        <output className="mt-2 block animate-[rise_0.4s_var(--ease-out-expo)_both] [--rise:4px] text-xs text-emerald-400">
          {m.footer_newsletter_success()}
        </output>
      ) : (
        <p className="mt-2 text-xs text-fd-muted-foreground">{m.footer_newsletter_fineprint()}</p>
      )}
    </form>
  );
}

function textField(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
