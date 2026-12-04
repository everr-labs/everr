// verify-web-app web-record example: when a dashboard's panels first draw, cold
// and on three warm reloads, written to $OPFS_MEASURE_OUT/opfs-instant-panels.json.
// Run after web-seed and the dashboard-runbook apply:
// $V web-record --steps .agents/skills/verify-web-app/scripts/record-examples/opfs-instant-panels.ts
import { writeFileSync } from "node:fs";
import type { Recorder } from "../record.ts";

const PANEL_QUERY_URL_PART = btoa('"runPanelQuery_');
// Local ClickHouse answers in tens of milliseconds; a production panel query
// takes seconds.
const PRODUCTION_PANEL_LATENCY_MS = 1500;

declare global {
  interface Window {
    __panelsDrawnAt?: number;
  }
}

export default async (r: Recorder) => {
  const { page } = r;
  await page.addInitScript(() => {
    // Vite's dev server loads hundreds of modules, past the default 250 entries.
    performance.setResourceTimingBufferSize(5000);
    const drawn = () =>
      [...document.querySelectorAll("main *")].filter(
        (e) => e.children.length === 0 && e.textContent?.trim() === "3",
      ).length >= 2;
    new MutationObserver((_, observer) => {
      if (window.__panelsDrawnAt === undefined && drawn()) {
        window.__panelsDrawnAt = performance.now();
        observer.disconnect();
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  const measure = async (label: string) => {
    await page.waitForFunction(() => window.__panelsDrawnAt !== undefined, null, { timeout: 30000 });
    return page.evaluate(
      ([fn, name]) => ({
        label: name,
        drawnMs: Math.round(window.__panelsDrawnAt ?? -1),
        panelRequests: performance
          .getEntriesByType("resource")
          .filter((e) => e.name.includes(fn))
          .map((e) => [Math.round(e.startTime), Math.round((e as PerformanceResourceTiming).responseEnd)]),
        storeChunks: performance
          .getEntriesByType("resource")
          .filter((e) => /opfs-lsm|docstore|shared-worker|engine.*wasm/.test(e.name))
          .map((e) => [e.name.split("/").pop()?.split("?")[0], Math.round(e.startTime), Math.round((e as PerformanceResourceTiming).responseEnd)]),
      }),
      [PANEL_QUERY_URL_PART, label] as const,
    );
  };
  const results = [];
  const url = `${r.base}/dashboards/verify/traffic`;
  await page.route(`**/_serverFn/*${PANEL_QUERY_URL_PART}*`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, PRODUCTION_PANEL_LATENCY_MS));
    await route.continue();
  });

  r.step("cold");
  await r.caption(`First visit, nothing stored: panels wait for their ${PRODUCTION_PANEL_LATENCY_MS} ms queries`);
  await page.goto(url);
  results.push(await measure("cold"));
  await r.hold(1500);
  await r.frame("cold");

  for (const n of [1, 2, 3]) {
    r.step(`warm-${n}`);
    await r.caption("Reload: panels draw the stored result while the queries run", { tone: "good" });
    await page.reload();
    results.push(await measure(`warm-${n}`));
    await page.waitForTimeout(PRODUCTION_PANEL_LATENCY_MS + 500);
    results[results.length - 1] = { ...results.at(-1)!, ...(await measure(`warm-${n}`)) };
  }
  await r.frame("warm");
  await page.unroute(`**/_serverFn/*${PANEL_QUERY_URL_PART}*`);
  await r.caption("");
  writeFileSync(`${process.env.OPFS_MEASURE_OUT ?? "."}/opfs-instant-panels.json`, JSON.stringify(results, null, 2));
  await r.hold(1000);
};
