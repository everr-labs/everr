import type { ClipSubject, CoveringClip } from "@everr/telemetry-explorer/recordings";
import { appQueryOptions, dataQueryOptions } from "@everr/ui/lib/query-options";
import { keepPreviousData } from "@tanstack/react-query";
import { getClipEvents, getCoveringClips } from "./server";
import type { ClipEvents } from "./session.ts";

/** The events of a Clip with the end the Clip had when they were asked for. */
type LoadedClip = ClipEvents & { endMs: number };

export type RecordedEvent = ClipEvents["events"][number];
export type RecordingGap = ClipEvents["gaps"][number];

export class ClipEventsError extends Error {
  constructor(readonly code: "too_large" | "not_found" | "internal") {
    super(`Could not load the recording: ${code}`);
    this.name = "ClipEventsError";
  }
}

// An answer with nothing in it may only mean the Segments, or the one that opens
// the Clip, had not arrived yet, so it is looked up again after a while.
const EMPTY_STALE_MS = 30_000;

// Keys hold the record's identity only. A time resolved against now in a key
// refetches on every render.
export const coveringClipsOptions = (subject: ClipSubject) =>
  dataQueryOptions({
    queryKey: ["recordings", "covering", subject],
    queryFn: () => getCoveringClips({ data: subject }),
    staleTime: (query) => (query.state.data?.length ? Number.POSITIVE_INFINITY : EMPTY_STALE_MS),
  });

// Events with no gap are the whole Clip. Without events, or with gaps, Segments may still arrive.
const isSettled = (data: ClipEvents | undefined) =>
  data !== undefined && data.events.length > 0 && data.gaps.length === 0;

// A refresh leaves the events alone unless it shows the Clip longer: the end is
// in the key, so a longer Clip is fetched again. The player keeps the events it
// has while that loads, so a live Clip keeps playing across a refresh. An empty
// answer is asked again once stale, or by Retry.
export const clipEventsOptions = (clip: Pick<CoveringClip, "clipId" | "startMs" | "endMs">) =>
  // oxlint-disable-next-line query/exhaustive-deps -- startMs belongs to the Clip the id names
  appQueryOptions({
    queryKey: ["recordings", "events", clip.clipId, clip.endMs],
    queryFn: async ({ signal }): Promise<LoadedClip> => {
      const response = await getClipEvents({
        data: { clipId: clip.clipId, startMs: clip.startMs },
        signal,
      });
      if (!response.ok) {
        throw new ClipEventsError(
          response.status === 413
            ? "too_large"
            : response.status === 404
              ? "not_found"
              : "internal",
        );
      }
      const events: ClipEvents = await response.json();
      return { ...events, endMs: clip.endMs };
    },
    placeholderData: keepPreviousData,
    staleTime: (query) => (isSettled(query.state.data) ? Number.POSITIVE_INFINITY : EMPTY_STALE_MS),
    // A Clip is megabytes, up to tens of them parsed. Clicking through records
    // must not leave one per click in the tab, so it goes seconds after its
    // player does, long enough for a remount to find it.
    gcTime: 5_000,
    retry: (failures, error) => !(error instanceof ClipEventsError) && failures < 3,
  });
