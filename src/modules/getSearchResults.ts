import {
  convertSStoHHMMSS,
  isTopicAuthor,
  shuffle,
  stripTopic,
  withTopicSuffix,
} from "@utils";

const INVIDIOUS_SEARCH_INSTANCES = [
  "https://y.com.sb",
  "https://yt.chocolatemoo53.com",
  "https://invi.susurrando.com",
  "https://yt.omada.cafe",
  "https://watch.privacy.com.de",
  "https://invidious.f5.si",
] as const;

const INSTANCE_TIMEOUT_MS = 8000;
const AVATAR_HOST = /(^|\.)(googleusercontent\.com|ggpht\.com)$/;

const FILTER_PARAMS: Record<string, Record<string, string>> = {
  all: { type: "all" },
  song: { type: "video" },
  artist: { type: "channel" },
  relevance: { type: "video", sort_by: "relevance" },
  upload_date: { type: "video", sort_by: "upload_date" },
  view_count: { type: "video", sort_by: "view_count" },
  playlist: { type: "playlist" },
  channel: { type: "channel" },
};

interface InvidiousThumbnail {
  url: string;
  width?: number;
}

interface InvidiousVideo {
  type: "video";
  videoId: string;
  title: string;
  author?: string;
  authorId?: string;
  authorVerified?: boolean;
  description?: string;
  lengthSeconds?: number;
  viewCountText?: string;
  viewCount?: number;
  publishedText?: string;
  published?: number;
}

interface InvidiousPlaylist {
  type: "playlist";
  playlistId: string;
  title: string;
  author?: string;
  videoCount?: number;
  playlistThumbnail?: string;
}

interface InvidiousChannel {
  type: "channel";
  authorId: string;
  author: string;
  authorThumbnails?: InvidiousThumbnail[];
  subCount?: number;
  videoCount?: number;
  description?: string;
}

type InvidiousSearchItem =
  | InvidiousVideo
  | InvidiousPlaylist
  | InvidiousChannel
  | { type: string; [key: string]: unknown };

let lastWorkingInstance: string | null = null;

export function isInvidiousFilter(filter: string): boolean {
  return filter in FILTER_PARAMS;
}

function extractImageId(rawUrl?: string): string {
  if (!rawUrl) return "";
  const fullUrl = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
  if (fullUrl.includes("/vi/")) {
    return fullUrl.split("/vi/")[1]?.split("/")[0] || "";
  }
  try {
    const urlObj = new URL(fullUrl);
    if (!AVATAR_HOST.test(urlObj.hostname)) return "";
    const segments = urlObj.pathname.split("/").filter(Boolean);
    const id = segments.pop()?.split("=")[0] || "";
    if (!id) return "";
    return segments.length ? `/${segments.join("/")}/${id}` : `/${id}`;
  } catch {
    return "";
  }
}

function pickBestThumbnail(thumbnails?: InvidiousThumbnail[]): string {
  if (!thumbnails?.length) return "";
  const sorted = [...thumbnails].sort(
    (a, b) => (b.width || 0) - (a.width || 0),
  );
  return sorted[0]?.url || "";
}

function formatCompactCount(count: number | undefined, suffix: string): string {
  if (typeof count !== "number" || !Number.isFinite(count)) return "";
  return `${count.toLocaleString()} ${suffix}`;
}

/** Normalizes an Invidious `/api/v1/search` entry into ytify's `YTItem | YTListItem` shape. */
export function mapInvidiousSearchItem(
  item: unknown,
): YTItem | YTListItem | null {
  if (!item || typeof item !== "object") return null;
  const obj = item as InvidiousSearchItem;

  if (obj.type === "video") {
    const v = obj as InvidiousVideo;
    if (!v.videoId || !v.title) return null;

    const length = typeof v.lengthSeconds === "number" ? v.lengthSeconds : 0;
    // Match ytify's Shorts filter in src/backend/utils.ts
    if (length > 0 && length < 90) return null;

    const views = v.viewCountText || formatCompactCount(v.viewCount, "views");
    const subtext = [views, v.publishedText].filter(Boolean).join(" • ");

    return {
      id: v.videoId,
      title: v.title,
      duration: length > 0 ? convertSStoHHMMSS(length) : "00:00",
      author: v.author || "Unknown",
      authorId: v.authorId || "",
      subtext,
      type: "video",
    };
  }

  if (obj.type === "playlist") {
    const p = obj as InvidiousPlaylist;
    if (!p.playlistId || !p.title) return null;
    // Skip YouTube Mix / radio playlists to match src/backend/utils.ts
    if (p.playlistId.startsWith("RD")) return null;

    return {
      id: p.playlistId,
      name: p.title,
      author: p.author || undefined,
      videoCount:
        typeof p.videoCount === "number" ? `${p.videoCount} videos` : undefined,
      img: extractImageId(p.playlistThumbnail),
      type: "playlist",
    };
  }

  if (obj.type === "channel") {
    const c = obj as InvidiousChannel;
    if (!c.authorId || !c.author) return null;

    return {
      id: c.authorId,
      name: c.author,
      subscribers: formatCompactCount(c.subCount, "subscribers") || undefined,
      videoCount:
        typeof c.videoCount === "number" ? `${c.videoCount} videos` : undefined,
      description: c.description || undefined,
      img: extractImageId(pickBestThumbnail(c.authorThumbnails)),
      type: "channel",
    };
  }

  return null;
}

function getOrderedInstances(): string[] {
  const rest: string[] = INVIDIOUS_SEARCH_INSTANCES.filter(
    (url) => url !== lastWorkingInstance,
  );
  const ordered = shuffle(rest);
  if (lastWorkingInstance) ordered.unshift(lastWorkingInstance);
  return ordered;
}

function parsePublishedFallback(text?: string): number {
  if (!text) return 0;
  const match = text.match(
    /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i,
  );
  if (!match) return 0;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2592000,
    year: 31536000,
  };
  return Math.floor(Date.now() / 1000) - value * (multipliers[unit] || 0);
}

function parseViewCountFallback(text?: string): number {
  if (!text) return 0;
  const match = text.replace(/,/g, "").match(/([\d.]+)\s*([KMB])?/i);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return 0;
  const suffix = (match[2] || "").toUpperCase();
  const mult =
    suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : suffix === "K" ? 1e3 : 1;
  return Math.round(num * mult);
}

function getPublishedSeconds(item: InvidiousVideo): number {
  if (typeof item.published === "number" && item.published > 0) {
    return item.published;
  }
  return parsePublishedFallback(item.publishedText);
}

function getViewCount(item: InvidiousVideo): number {
  if (typeof item.viewCount === "number" && item.viewCount >= 0) {
    return item.viewCount;
  }
  return parseViewCountFallback(item.viewCountText);
}

function sortRawResults(data: unknown[], filter: string): unknown[] {
  if (filter !== "upload_date" && filter !== "view_count") return data;

  return [...data].sort((a, b) => {
    const va = a as InvidiousVideo;
    const vb = b as InvidiousVideo;
    if (va?.type !== "video" || vb?.type !== "video") return 0;
    if (filter === "upload_date") {
      return getPublishedSeconds(vb) - getPublishedSeconds(va);
    }
    return getViewCount(vb) - getViewCount(va);
  });
}

async function fetchFromInstance(
  baseUrl: string,
  query: string,
  filter: string,
  signal?: AbortSignal,
): Promise<(YTItem | YTListItem)[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), INSTANCE_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });

  const url = new URL("/api/v1/search", baseUrl);
  url.searchParams.set(
    "q",
    filter === "song" || filter === "artist" ? `${query} - Topic` : query,
  );
  const params = FILTER_PARAMS[filter] || FILTER_PARAMS.all;
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }

  try {
    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const data: unknown = await res.json();
    if (!Array.isArray(data)) {
      throw new Error("Invalid search response");
    }

    const sorted = sortRawResults(data, filter);
    let items: (YTItem | YTListItem)[];

    if (filter === "song") {
      const topicSongs: YTItem[] = [];
      const officialArtTracks: YTItem[] = [];

      for (const raw of sorted) {
        const item = mapInvidiousSearchItem(raw);
        if (!item || item.type !== "video") continue;
        const song: YTItem = { ...item, type: "song", subtext: undefined };
        if (isTopicAuthor(item.author)) {
          topicSongs.push(song);
        } else {
          // Merged Official Artist Channels (e.g. mogwaiTV) drop the "- Topic"
          // suffix; their Art Tracks still surface as verified videos with empty
          // search descriptions.
          const v = raw as InvidiousVideo;
          if (v.authorVerified && !v.description) {
            officialArtTracks.push({
              ...song,
              author: withTopicSuffix(item.author),
            });
          }
        }
      }

      items = topicSongs.length > 0 ? topicSongs : officialArtTracks;
    } else {
      items = sorted
        .map((raw) => {
          if (filter === "artist") {
            const rawChannel = raw as InvidiousChannel;
            if (
              typeof rawChannel?.subCount === "number" &&
              rawChannel.subCount < 10
            ) {
              return null;
            }
            const item = mapInvidiousSearchItem(raw);
            if (!item || item.type !== "channel" || !isTopicAuthor(item.name)) {
              return null;
            }
            return {
              id: item.id,
              name: stripTopic(item.name),
              img: item.img,
              type: "artist",
            } as YTArtistItem;
          }
          return mapInvidiousSearchItem(raw);
        })
        .filter((item): item is YTItem | YTListItem => item !== null);
    }

    if (items.length === 0) {
      throw new Error("No valid search results");
    }

    return items;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Fetches YouTube search results directly from browser-compatible Invidious
 * instances with failover and remembers the last healthy instance.
 */
export async function fetchInvidiousSearch(
  query: string,
  filter: string,
  signal?: AbortSignal,
): Promise<(YTItem | YTListItem)[]> {
  const instances = getOrderedInstances();
  let lastError: unknown = null;

  for (const instance of instances) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    try {
      const items = await fetchFromInstance(instance, query, filter, signal);
      lastWorkingInstance = instance;
      return items;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All search instances failed");
}

export function resetSearchInstanceForTests(): void {
  lastWorkingInstance = null;
}
