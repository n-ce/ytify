import { store } from "@stores";
import { isTopicAuthor } from "@utils";

type SponsorSegment = [number, number];

let currentVideoId: string = "";
let segments: SponsorSegment[] = [];
let fetchAbortController: AbortController | null = null;
let skippingToEnd: number | null = null;

const DEFAULT_CATEGORIES = JSON.stringify([
  "sponsor",
  "selfpromo",
  "interaction",
  "intro",
  "outro",
  "preview",
  "music_offtopic",
]);

export async function fetchSponsorSegments(
  videoId: string,
  author?: string,
): Promise<void> {
  if (fetchAbortController) {
    fetchAbortController.abort();
    fetchAbortController = null;
  }

  if (videoId === currentVideoId && segments.length > 0) {
    return;
  }

  currentVideoId = videoId;
  segments = [];
  skippingToEnd = null;

  // "- Topic" / music uploads are excluded: SponsorBlock data on them is noise.
  if (!store.config.sponsorblock || !videoId || isTopicAuthor(author)) {
    return;
  }

  fetchAbortController = new AbortController();
  try {
    const url = `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${encodeURIComponent(DEFAULT_CATEGORIES)}`;
    const res = await fetch(url, { signal: fetchAbortController.signal });
    if (!res.ok) return;
    const data = (await res.json()) as Array<{ segment: [number, number] }>;
    if (videoId === currentVideoId && Array.isArray(data)) {
      segments = data
        .map((d) => d.segment)
        .filter((s) => Array.isArray(s) && s.length === 2 && s[1] > s[0])
        .sort((a, b) => a[0] - b[0]);
    }
  } catch {
    // Non-blocking fail on network or abort
  }
}

export function checkSponsorBlock(currentTime: number): void {
  // Never skip inside music ("- Topic") playback.
  if (
    !store.config.sponsorblock ||
    store.player.isMusic ||
    segments.length === 0
  ) {
    return;
  }

  // Prevent multiple seeks to the same target while browser is seeking
  if (skippingToEnd !== null) {
    if (currentTime >= skippingToEnd - 0.25) {
      skippingToEnd = null;
    } else {
      return;
    }
  }

  for (const [start, end] of segments) {
    if (currentTime >= start && currentTime < end - 0.25) {
      skippingToEnd = end;
      store.player.audio.currentTime = end;
      if (store.player.isWatching && !store.player.isMusic) {
        const video = document.querySelector(
          ".watcher video",
        ) as HTMLVideoElement | null;
        if (video && Math.abs(video.currentTime - end) > 0.25) {
          video.currentTime = end;
        }
      }
      break;
    }
  }
}

export function clearSponsorSegments(): void {
  if (fetchAbortController) {
    fetchAbortController.abort();
    fetchAbortController = null;
  }
  currentVideoId = "";
  segments = [];
  skippingToEnd = null;
}
