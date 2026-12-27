import { setStore, store } from "@stores";
import { themer } from "@modules/theme";
import {
  fetchLyricsBySongId,
  fetchSimilarSongs,
  fetchSong,
  getCoverArtUrl,
  getStreamUrl,
  sendScrobble,
  songToTrackItem,
} from "./client";
import {
  addNavidromeHistory,
  isNavidromeConfigured,
  loadNavidromeConfig,
  parseNdId,
} from "./config";

let scrobbleSubmittedFor = "";
let nowPlayingSentFor = "";

export async function playNavidromeTrack(ndId: string): Promise<void> {
  const parsed = parseNdId(ndId);
  if (!parsed || parsed.kind !== "track") return;

  const cfg = loadNavidromeConfig();
  if (!isNavidromeConfigured(cfg)) {
    setStore((s) => {
      s.player.playbackState = "none";
      s.player.status = "Navidrome is not configured";
      s.snackbar = "Configure Navidrome in Settings first";
    });
    return;
  }

  scrobbleSubmittedFor = "";
  nowPlayingSentFor = "";

  setStore((s) => {
    s.player.isMusic = true;
    s.player.isWatching = false;
    s.player.saveProgress = false;
    s.player.playbackState = "loading";
    s.player.status = "Loading Audio...";
  });

  // Resolve full metadata if queue item is missing audioMeta or artwork.
  let streamItem: TrackItem = { ...store.player.stream, id: ndId };
  if (!streamItem.title || !streamItem.img || !streamItem.audioMeta) {
    try {
      const song = await fetchSong(parsed.rawId);
      if (song) {
        const mapped = songToTrackItem(song, cfg);
        streamItem = {
          ...streamItem,
          ...mapped,
          context: streamItem.context?.src
            ? streamItem.context
            : mapped.context,
        };
      }
    } catch {
      // Proceed with what we have; stream URL can still play.
    }
  }

  const artwork =
    streamItem.img?.replace(/([?&]size=)\d+/, "$1720") ||
    getCoverArtUrl(parsed.rawId, 720, cfg);

  setStore((s) => {
    s.player.stream = { ...streamItem, img: artwork };
    if (s.config.loadImage && artwork) {
      s.player.mediaArtwork = artwork;
    }
    s.player.status = "";
  });

  document.title = `${streamItem.title || "Navidrome"} - ytify`;

  if ("mediaSession" in navigator) {
    const { updateMediaSessionPosition } =
      await import("@modules/mediaSession");
    updateMediaSessionPosition();
    navigator.mediaSession.metadata = new MediaMetadata({
      title: streamItem.title,
      artist: streamItem.author,
      album: streamItem.albumTitle || "Navidrome",
      artwork:
        store.config.loadImage && artwork
          ? [
              { src: artwork, sizes: "192x192" },
              { src: artwork, sizes: "512x512" },
            ]
          : [],
    });
  }

  const streamUrl = getStreamUrl(parsed.rawId, store.config.quality, cfg);
  delete store.player.audio.dataset.retried;
  store.player.audio.src = streamUrl;
  store.player.audio.play().catch(() => {});
  themer();
}

export function recordNavidromePlay(track: TrackItem): void {
  const parsed = parseNdId(track?.id);
  if (!parsed || parsed.kind !== "track") return;
  addNavidromeHistory(track);
  if (nowPlayingSentFor !== parsed.rawId) {
    nowPlayingSentFor = parsed.rawId;
    void sendScrobble(parsed.rawId, false);
  }
}

export function onNavidromeTimeUpdate(
  ndId: string,
  seconds: number,
  fullDuration: number,
): void {
  const parsed = parseNdId(ndId);
  if (!parsed || parsed.kind !== "track") return;
  if (scrobbleSubmittedFor === parsed.rawId) return;
  if (fullDuration < 30) return;

  const threshold = Math.min(Math.floor(fullDuration * 0.5), 240);
  if (seconds >= threshold) {
    scrobbleSubmittedFor = parsed.rawId;
    void sendScrobble(parsed.rawId, true);
  }
}

export async function getNavidromeLyrics(ndId: string): Promise<{
  synced: boolean;
  lines: { time?: number; text: string }[];
} | null> {
  const parsed = parseNdId(ndId);
  if (!parsed || parsed.kind !== "track") return null;

  try {
    const list = await fetchLyricsBySongId(parsed.rawId);
    if (!list.length) return null;
    // Prefer synced lyrics over plain.
    const best = list.find((l) => l.synced && l.line?.length) || list[0];
    if (!best?.line?.length) return null;

    const synced = Boolean(best.synced);
    const lines = best.line
      .map((l) => ({
        text: (l.value || "").trim(),
        ...(synced && typeof l.start === "number"
          ? { time: l.start / 1000 }
          : {}),
      }))
      .filter((l) => l.text.length > 0);

    return lines.length ? { synced, lines } : null;
  } catch {
    return null;
  }
}

export async function getNavidromeRadio(ndId: string): Promise<TrackItem[]> {
  const parsed = parseNdId(ndId);
  if (!parsed || parsed.kind !== "track") return [];
  const cfg = loadNavidromeConfig();
  const songs = await fetchSimilarSongs(parsed.rawId, 25);
  return songs.map((s) => songToTrackItem(s, cfg));
}
