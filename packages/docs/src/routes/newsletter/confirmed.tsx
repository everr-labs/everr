import { createFileRoute, Link } from "@tanstack/react-router";
import { Footer } from "@/components/footer";
import { Mascot } from "@/components/mascot";
import { Button } from "@/components/ui/button";
import { sectionLead } from "@/components/ui/type";
import { seoHead } from "@/lib/page-head";

// Where Brevo's double opt-in link lands (BREVO_NEWSLETTER_REDIRECT_URL). English only:
// the redirect URL is one setting for every subscriber
export const Route = createFileRoute("/newsletter/confirmed")({
  component: NewsletterConfirmed,
  head: () => {
    const head = seoHead({ path: "/newsletter/confirmed", title: "You’re subscribed - Everr" });
    return { ...head, meta: [...head.meta, { name: "robots", content: "noindex" }] };
  },
});

function NewsletterConfirmed() {
  return (
    <>
      <section className="relative flex-1 overflow-hidden text-foreground">
        <div className="relative mx-auto grid max-w-7xl gap-12 px-4 pt-10 pb-20 sm:px-6 md:pt-16 md:pb-28 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:gap-16">
          <div>
            <p className="inline-flex max-w-full animate-[rise_0.6s_var(--ease-out-expo)_both] [--rise:-8px] items-center gap-2 rounded-lg border border-fd-border bg-fd-card/70 px-3 py-2 font-mono text-xs leading-tight backdrop-blur">
              <span className="shrink-0 text-sky-400">INFO</span>
              <span className="truncate text-fd-muted-foreground">
                newsletter.subscription.confirmed
              </span>
            </p>

            <h1 className="display mt-10 animate-[rise_0.8s_var(--ease-out-expo)_0.1s_both] text-[clamp(2.75rem,6.6vw,6rem)]">
              You’re subscribed.
            </h1>
            <p
              className={`${sectionLead} mt-6 max-w-[34rem] animate-[rise_0.8s_var(--ease-out-expo)_0.2s_both]`}
            >
              Thanks for confirming your email. Product updates and write-ups from the Everr team
              will land in your inbox.
            </p>
            <div className="mt-8 flex animate-[rise_0.8s_var(--ease-out-expo)_0.3s_both] flex-wrap items-center gap-3">
              <Button nativeButton={false} render={<Link to="/blog" />}>
                Read the blog
              </Button>
              <Button
                variant="secondary"
                nativeButton={false}
                render={<Link to="/docs/$" params={{ _splat: "" }} />}
              >
                Browse the docs
              </Button>
            </div>
          </div>

          <Mascot
            glow
            reach={40}
            eyesClassName="fill-primary"
            raysClassName="fill-primary"
            className="w-[min(50vw,14rem)] animate-[pop_1s_var(--ease-out-expo)_0.15s_both] lg:w-[clamp(16rem,26vw,24rem)]"
          />
        </div>
      </section>
      <Footer />
    </>
  );
}
