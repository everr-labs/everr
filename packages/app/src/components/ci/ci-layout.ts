/** Class names for the layout every CI level shares: Runs, a workflow, a job. */

/**
 * The column every CI level is laid out in. Nothing in it shrinks: on a short
 * window the page scrolls instead of squashing the tiles.
 */
export const CI_LEVEL =
  "mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 pt-5 pb-6 *:shrink-0";
/** The box around a CI page's lists. */
export const CI_PANEL = "overflow-hidden rounded-md border";
/**
 * The panel holding a level's tabs: as tall as its rows, growing into the rest
 * of the page at most, where its body scrolls so the numbers above stay in
 * view. It starts from 24rem (less when its rows need less) and doesn't
 * shrink below it, so on a short window the page scrolls instead.
 */
export const CI_TABLE_PANEL = `${CI_PANEL} flex shrink-0 grow basis-96 max-h-max flex-col`;
