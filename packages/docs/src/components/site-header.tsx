import { Dialog } from "@base-ui/react/dialog";
import { cn } from "@everr/ui/lib/utils";
import { SiDiscord, SiGithub } from "@icons-pack/react-simple-icons";
import { Link, useLocation } from "@tanstack/react-router";
import FumaLink from "fumadocs-core/link";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { Search } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useGlide } from "@/components/ui/use-glide";
import { GithubInfo } from "@/components/github-info";
import { LanguageList, LanguageMenu } from "@/components/language-switch";
import { Mascot } from "@/components/mascot";
import { DISCORD_URL, GITHUB_URL, SIGN_UP_URL } from "@/constants";
import { m } from "@/paraglide/messages";

const NAV_LINKS = [
  { text: m.nav_docs, url: "/docs" },
  { text: m.nav_pricing, url: "/pricing" },
  { text: m.nav_devlog, url: "/devlog" },
  { text: m.nav_blog, url: "/blog" },
] as const;

const focusRing =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

// The header condenses a little way down the page (96px, the same line as
// --scrolled in docs.css) and opens again only near the very top (32px). The
// gap between the two keeps it from flipping back and forth when the page rests
// around one line. The band spans that gap, so the observer reports only when
// the page crosses one of its edges.
function useCondense() {
  const header = useRef<HTMLElement>(null);
  const band = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = header.current;
    const target = band.current;
    if (!el || !target) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (!entry.isIntersecting) el.dataset.scrolled = "true";
        else if (entry.boundingClientRect.top >= 0) el.dataset.scrolled = "false";
        // Inside the band it keeps its state. Starting there, it is what CSS drew: open.
        else el.dataset.scrolled ??= "false";
      },
      { threshold: [0, 1] },
    );
    io.observe(target);
    return () => io.disconnect();
  }, []);
  return { header, band };
}

// A label that folds away sideways when the header condenses. The caller says
// when, with `scrolled:` classes.
function Folding({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        "grid grid-cols-[1fr] opacity-100 transition-[grid-template-columns,opacity] duration-500 ease-out-expo",
        className,
      )}
    >
      <span className="overflow-hidden whitespace-nowrap">{children}</span>
    </span>
  );
}

export function SiteHeader() {
  const { pathname } = useLocation();

  // The docs draw their own bar inside their layout (DocsHeader), with the docs sections in
  // place of the site links
  if (pathname.startsWith("/docs")) return null;

  return <IslandHeader pathname={pathname} />;
}

// Everywhere else the header is part of the page at the top, tall, with the
// logo at size. Once the page moves it gathers into an island that floats
// over it. The header keeps its tall box either way, so nothing below shifts.
function IslandHeader({ pathname }: { pathname: string }) {
  const { header, band } = useCondense();
  return (
    <>
      <div
        ref={band}
        aria-hidden="true"
        className="pointer-events-none absolute top-8 left-0 h-16 w-px"
      />
      <header
        ref={header}
        id="nd-nav"
        data-condense=""
        className="pointer-events-none sticky top-0 z-40 h-16 md:h-24"
      >
        <div className="mx-auto max-w-7xl transition-[max-width,padding] duration-500 ease-out-expo scrolled:max-w-[43rem] island:px-3 island:pt-2">
          <nav
            aria-label={m.nav_main()}
            className="pointer-events-auto flex items-center gap-2 rounded-full border transition-[height,padding,background-color,border-color,box-shadow] duration-500 ease-out-expo md:h-24 md:border-transparent md:px-6 island:h-12 island:border-white/12 island:bg-card/80 island:pr-1.5 island:pl-3.5 island:shadow-[0_16px_40px_-12px_rgb(0_0_0/0.8)] island:backdrop-blur-xl"
          >
            <Link
              to="/"
              aria-label={m.nav_home()}
              className={cn(
                "flex items-center rounded-md font-heading font-semibold transition-[margin,font-size] duration-500 ease-out-expo",
                "md:mr-8 md:text-[40px] island:mr-1 island:text-[26px]",
                focusRing,
              )}
            >
              {/* The mark keeps an eye on the pointer */}
              <Mascot
                reach={30}
                eyesClassName="fill-primary"
                raysClassName="fill-primary"
                className="size-7 shrink-0 transition-[width,height] duration-500 ease-out-expo md:size-11 island:size-7"
              />
              {/* Phones keep the wordmark in the island */}
              <Folding className="md:scrolled:grid-cols-[0fr] md:scrolled:opacity-0">
                <span className="pl-0.5">everr</span>
              </Folding>
            </Link>
            {/* Beside the big wordmark, the bar's middle is not where the eye puts it: the letters
              sit below it, and so does the body of the mark. The items drop to meet them. */}
            <div className="flex min-w-0 flex-1 items-center gap-2 transition-[translate] duration-500 ease-out-expo md:translate-y-[3px] scrolled:translate-y-0">
              <DesktopLinks pathname={pathname} />
              <Actions pathname={pathname} />
            </div>
          </nav>
        </div>
      </header>
    </>
  );
}

// The plain logo, for the docs bar: it doesn't condense like the island's
export function SiteLogo() {
  return (
    <Link
      to="/"
      aria-label={m.nav_home()}
      className={cn(
        "flex shrink-0 items-center rounded-md font-heading text-[26px] font-semibold",
        focusRing,
      )}
    >
      <Mascot
        reach={30}
        eyesClassName="fill-primary"
        raysClassName="fill-primary"
        className="size-7 shrink-0"
      />
      <span className="pl-0.5">everr</span>
    </Link>
  );
}

export function Actions({ pathname, menu = true }: { pathname: string; menu?: boolean }) {
  return (
    <div className="ml-auto flex items-center gap-1">
      <SearchButton />
      <GithubInfo
        aria-label={m.nav_github_label()}
        owner="everr-labs"
        repo="everr"
        className={cn("items-center max-md:hidden", focusRing)}
      />
      <LanguageMenu
        short
        className={cn(
          "h-9 rounded-full px-2.5 text-sm text-foreground/65 transition-colors hover:bg-foreground/10 hover:text-foreground data-[popup-open]:bg-foreground/10 data-[popup-open]:text-foreground max-md:hidden",
          focusRing,
        )}
      />
      <a
        href={SIGN_UP_URL}
        className={cn(
          "ml-2 inline-flex h-9 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground transition-transform duration-200 ease-out-expo hover:scale-[1.04] active:scale-[0.98] max-[380px]:hidden",
          focusRing,
        )}
      >
        {m.get_started()}
      </a>
      {menu && <MobileMenu pathname={pathname} />}
    </div>
  );
}

// One highlight for the whole list. It rests on the current page, travels to
// whichever link the pointer or the keyboard is on, and is a single element
// the whole time, so it never drops out between two links or two pages.
function DesktopLinks({ pathname }: { pathname: string }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const current = NAV_LINKS.find(({ url }) => pathname.startsWith(url))?.url ?? null;
  const lit = hovered ?? current;
  useGlide(list, pill, lit);
  // Translucent: the island sits over the page, so there is no single background to mix with
  const fill = "bg-foreground/10";

  return (
    <ul
      ref={list}
      className="group/glide relative flex items-center max-md:hidden"
      onPointerLeave={() => setHovered(null)}
    >
      <li aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0">
        <span
          ref={pill}
          className={cn(
            "block h-full w-0 rounded-full opacity-0 will-change-transform transition-[transform,width,opacity] duration-300 ease-out-expo",
            fill,
          )}
        />
      </li>
      {NAV_LINKS.map(({ text, url }) => {
        const active = url === current;
        return (
          <li key={url} data-glide={url} className="relative">
            <FumaLink
              href={url}
              aria-current={active ? "page" : undefined}
              onPointerEnter={() => setHovered(url)}
              onFocus={() => setHovered(url)}
              onBlur={() => setHovered(null)}
              className={cn(
                // Only the text eases: the highlight hands over to the pill in one frame
                "block rounded-full px-3 py-2 text-sm transition-[color]",
                active
                  ? // Until the pill is placed, the current link carries the highlight itself
                    cn("text-foreground group-data-glide-ready/glide:bg-transparent", fill)
                  : "text-foreground/65 hover:text-foreground",
                focusRing,
              )}
            >
              {text()}
            </FumaLink>
          </li>
        );
      })}
    </ul>
  );
}

function SearchButton() {
  const { enabled, setOpenSearch } = useSearchContext();
  if (!enabled) return null;

  return (
    <button
      type="button"
      onClick={() => setOpenSearch(true)}
      aria-label={m.nav_search_label()}
      className={cn(
        "flex h-9 cursor-pointer items-center rounded-full px-2.5 text-sm text-foreground/65 transition-colors hover:bg-foreground/10 hover:text-foreground",
        focusRing,
      )}
    >
      <Search className="size-4 shrink-0" aria-hidden="true" />
      <span className="max-lg:hidden">
        <Folding className="scrolled:grid-cols-[0fr] scrolled:opacity-0">
          <span className="flex items-center gap-2 pl-2">
            {m.nav_search()}
            <kbd className="rounded-md border border-border px-1.5 py-0.5 font-sans text-[11px] leading-none text-foreground/50">
              ⌘K
            </kbd>
          </span>
        </Folding>
      </span>
    </button>
  );
}

function MobileMenu({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(false);
  // A full modal would also lock the page, but it makes the header inert, and the trigger there
  // is the menu's close button. So the menu only traps focus and holds the page still itself
  const setMenu = (next: boolean) => {
    setOpen(next);
    document.documentElement.style.overflow = next ? "hidden" : "";
  };
  const close = () => setMenu(false);
  // Leaving for the docs or going back while it is open drops the header, so let the page go
  useEffect(() => () => void (document.documentElement.style.overflow = ""), []);

  return (
    <Dialog.Root open={open} onOpenChange={setMenu} modal="trap-focus">
      <Dialog.Trigger
        aria-label={open ? m.nav_menu_close() : m.nav_menu_open()}
        className={cn(
          "relative z-50 grid size-9 cursor-pointer place-items-center rounded-full md:hidden",
          focusRing,
        )}
      >
        <span className="relative block h-3 w-5" aria-hidden="true">
          <span
            className={cn(
              "absolute inset-x-0 top-0 h-0.5 rounded-full bg-foreground transition-transform duration-300 ease-out-expo",
              open && "translate-y-[5px] rotate-45",
            )}
          />
          <span
            className={cn(
              "absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground transition-transform duration-300 ease-out-expo",
              open && "-translate-y-[5px] -rotate-45",
            )}
          />
        </span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Popup className="fixed inset-0 z-30 flex flex-col bg-background px-6 pt-20 pb-8 transition-opacity duration-300 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 md:hidden">
          <Dialog.Title className="sr-only">{m.nav_menu()}</Dialog.Title>
          <ul className="grid">
            {NAV_LINKS.map(({ text, url }, i) => (
              <motion.li
                key={url}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.05 + i * 0.06, ease: [0.16, 1, 0.3, 1] }}
                className="border-b border-border"
              >
                <FumaLink
                  href={url}
                  onClick={close}
                  aria-current={pathname.startsWith(url) ? "page" : undefined}
                  className="display flex items-center justify-between py-5 text-[44px] aria-[current=page]:text-primary"
                >
                  {text()}
                </FumaLink>
              </motion.li>
            ))}
          </ul>
          <div className="mt-8 flex gap-6 text-foreground/70">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-2 text-base"
            >
              <SiGithub className="size-4" aria-hidden="true" /> GitHub
            </a>
            <a
              href={DISCORD_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-2 text-base"
            >
              <SiDiscord className="size-4" aria-hidden="true" /> Discord
            </a>
          </div>
          <LanguageList className="mt-6 border-t border-border pt-6 text-base" />
          <a
            href={SIGN_UP_URL}
            className="mt-auto inline-flex h-13 items-center justify-center rounded-full bg-primary text-base font-semibold text-primary-foreground"
          >
            {m.get_started()}
          </a>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
