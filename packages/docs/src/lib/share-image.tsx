import { everrLogoPaths } from "@everr/ui/components/everr-logo-paths";
import instrumentSansFontBase64 from "@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2?inline";
import { ImageResponse } from "@takumi-rs/image-response";
import type { ReactNode } from "react";
import { cacheShareImage } from "@/lib/og-cache";
import stylesheet from "@/styles/docs.css?inline";

function decodeInlineFont(dataUrl: string): ArrayBuffer {
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

const instrumentSansFontData = decodeInlineFont(instrumentSansFontBase64);

// The mark as the site header draws it on the dark theme: a light body, lime eyes and rays
const LIGHT = "#fafafa";
const PRIMARY = "#C4E901";
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 657 657" fill-rule="evenodd"><path fill="${LIGHT}" d="${everrLogoPaths.body}"/><path fill="${LIGHT}" d="${everrLogoPaths.antenna}"/><path fill="${PRIMARY}" d="${everrLogoPaths.rays}"/><path fill="${PRIMARY}" d="${everrLogoPaths.leftEye}${everrLogoPaths.rightEye}"/></svg>`;
const markSrc = `data:image/svg+xml;base64,${btoa(mark)}`;

// A 1200x630 card: the logo and the kind of page (Blog, Devlog, Docs) on top, the page below,
// and the site's address in the bottom right, after the footer if the page has one
export function renderShareImage(kind: string, children: ReactNode, footer?: ReactNode) {
  const image = new ImageResponse(
    <div
      className="flex flex-col w-full h-full px-[72px] py-[60px] bg-[#0a0a0a] text-neutral-50"
      style={{ fontFamily: "Instrument Sans" }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <img src={markSrc} width={48} height={48} alt="" />
          <div className="text-[40px] font-semibold">everr</div>
        </div>
        <div className="text-base font-semibold uppercase tracking-[0.15em] text-neutral-500">
          {kind}
        </div>
      </div>
      {children}
      <div
        className={`flex items-end justify-between${footer ? " border-t-2 border-white/10 pt-7" : ""}`}
      >
        {footer || <div />}
        <div className="text-xl font-semibold text-neutral-500">everr.dev</div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      format: "png",
      stylesheets: [stylesheet],
      fonts: [{ name: "Instrument Sans", data: instrumentSansFontData, style: "normal" as const }],
    },
  );
  return cacheShareImage(image);
}

// The page's own part of the card: an eyebrow (a date, a section), its title and description
export function ShareImageBody({
  eyebrow,
  eyebrowColor,
  title,
  description,
}: {
  eyebrow?: string;
  eyebrowColor?: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col flex-1 justify-center gap-4">
      {eyebrow && (
        <div
          className="text-sm font-bold uppercase tracking-[0.15em] text-neutral-500"
          style={eyebrowColor ? { color: eyebrowColor } : undefined}
        >
          {eyebrow}
        </div>
      )}
      <div className="text-5xl font-bold leading-[1.05] tracking-tight max-w-[900px]">{title}</div>
      {description && (
        <div className="text-xl leading-relaxed text-neutral-400 max-w-[800px]">{description}</div>
      )}
    </div>
  );
}
