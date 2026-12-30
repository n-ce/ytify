import { store } from "@stores";
import { convertSStoHHMMSS } from "@utils";

export const DISCOVER_API = "https://di.scover.workers.dev";
export const MGR_INDEX_URL =
  "https://n-ce.github.io/Moods-And-Genres-Dataset/mgr-index.json";

const MGR_CACHE_KEY = "mgr_index_cache_v1";
const MGR_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const ARTIST_META_CACHE_KEY = "discover_artist_featured_v1";
const RELATED_QUEUE_KEY = "discover_related_queue_v1";
const RELATED_SUBMITTED_KEY = "discover_related_submitted_v1";
const MAX_RELATED_QUEUE = 100;
const MAX_RELATED_SUBMITTED = 500;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

interface RelatedEdgePayload {
  id: string;
  title: string;
  author: string;
  authorId: string;
  lengthSeconds: number;
  genre?: string;
  viewCount?: number;
  likeCount?: number;
  published?: number;
  authorVerified?: boolean;
  aiMade?: boolean;
  related: Array<{
    id: string;
    title: string;
    author: string;
    authorId: string;
    lengthSeconds: number;
  }>;
}

function readRelatedQueue(): RelatedEdgePayload[] {
  try {
    const raw = localStorage.getItem(RELATED_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as RelatedEdgePayload[]) : [];
  } catch {
    return [];
  }
}

function writeRelatedQueue(queue: RelatedEdgePayload[]): void {
  try {
    if (queue.length === 0) localStorage.removeItem(RELATED_QUEUE_KEY);
    else
      localStorage.setItem(
        RELATED_QUEUE_KEY,
        JSON.stringify(queue.slice(-MAX_RELATED_QUEUE)),
      );
  } catch {}
}

function readSubmittedIds(): string[] {
  try {
    const raw = localStorage.getItem(RELATED_SUBMITTED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

function writeSubmittedIds(ids: string[]): void {
  try {
    const bounded = ids.slice(-MAX_RELATED_SUBMITTED);
    if (bounded.length === 0) localStorage.removeItem(RELATED_SUBMITTED_KEY);
    else localStorage.setItem(RELATED_SUBMITTED_KEY, JSON.stringify(bounded));
  } catch {}
}

export interface MgrCategory {
  name: string;
  kind: "mood" | "genre";
  params: string;
}

export interface MgrPlaylistMeta {
  name: string;
  img: string;
  author?: string;
  moods: { cat: string; shelf: string }[];
  genres: string[];
}

export interface MgrAlbumMeta {
  name: string;
  img: string;
  author: string;
  year?: string;
  genres: string[];
}

export interface MgrIndex {
  generatedAt: string;
  categories: Record<string, MgrCategory>;
  playlists: Record<string, MgrPlaylistMeta>;
  albums: Record<string, MgrAlbumMeta>;
}

export interface RelatedApiItem {
  id: string;
  weight: number;
  score: number;
  title?: string;
  author?: string;
  authorId?: string;
  lengthSeconds?: number;
  genre?: string;
  viewCount?: number;
  likeCount?: number;
  published?: number;
  authorVerified?: boolean;
  aiMade?: boolean;
}

export interface PersonalizedDiscovery {
  featuredPlaylists: YTPlaylistItem[];
  siblingPlaylists: YTPlaylistItem[];
  genreAlbums: YTAlbumItem[];
  matchedLabels: string[];
}

/** Remember an artist's `featuredOn` playlist IDs locally for the Discover <-> MGR bridge. */
export function cacheArtistFeaturedOn(
  artistId: string,
  featuredOn: YTPlaylistItem[] = [],
): void {
  if (!artistId || !featuredOn.length) return;
  try {
    const raw = localStorage.getItem(ARTIST_META_CACHE_KEY);
    const map = (raw ? JSON.parse(raw) : {}) as Record<
      string,
      YTPlaylistItem[]
    >;
    map[artistId] = featuredOn.slice(0, 10);
    // Bound stored entries so localStorage stays lean.
    const keys = Object.keys(map);
    if (keys.length > 60) {
      for (const k of keys.slice(0, keys.length - 60)) delete map[k];
    }
    localStorage.setItem(ARTIST_META_CACHE_KEY, JSON.stringify(map));
  } catch {}
}

export function getCachedArtistFeaturedMap(): Record<string, YTPlaylistItem[]> {
  try {
    const raw = localStorage.getItem(ARTIST_META_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, YTPlaylistItem[]>) : {};
  } catch {
    return {};
  }
}

export async function fetchMgrIndex(): Promise<MgrIndex | null> {
  try {
    const raw = localStorage.getItem(MGR_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { ts: number; data: MgrIndex };
      if (
        parsed?.data?.playlists &&
        Date.now() - parsed.ts < MGR_CACHE_TTL_MS
      ) {
        return parsed.data;
      }
    }
  } catch {}

  try {
    const res = await fetch(MGR_INDEX_URL, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MgrIndex;
    if (!data?.playlists) return null;
    try {
      localStorage.setItem(
        MGR_CACHE_KEY,
        JSON.stringify({ ts: Date.now(), data }),
      );
    } catch {}
    return data;
  } catch {
    return null;
  }
}

/**
 * MGR index stores bare googleusercontent tokens without a leading slash.
 * `generateImageUrl` expects either an 11-char video ID, an http(s) URL, or
 * a `/`-prefixed googleusercontent path.
 */
function normalizeMgrImg(img?: string): string {
  if (!img) return "";
  if (img.startsWith("/") || /^https?:\/\//.test(img)) return img;
  if (/^[a-zA-Z0-9_-]{11}$/.test(img)) return img;
  return `/${img}`;
}

/**
 * Zero-playlist-opening bridge:
 * artist X -> featuredOn playlist Y -> Y appears in mood/genre R
 * -> ranks sibling curated playlists + genre albums client-side.
 */
export function computePersonalizedDiscovery(
  mgr: MgrIndex | null,
  artistIds: string[],
): PersonalizedDiscovery {
  const featuredMap = getCachedArtistFeaturedMap();
  const featuredCounts = new Map<
    string,
    { playlist: YTPlaylistItem; count: number; order: number }
  >();

  artistIds.forEach((artistId, idx) => {
    const playlists = featuredMap[artistId] || [];
    for (const p of playlists) {
      if (!p?.id) continue;
      const existing = featuredCounts.get(p.id);
      if (existing) existing.count++;
      else featuredCounts.set(p.id, { playlist: p, count: 1, order: idx });
    }
  });

  const featuredPlaylists = [...featuredCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .sort((a, b) => a.order - b.order)
    .map((e) => e.playlist);

  if (!mgr) {
    return {
      featuredPlaylists,
      siblingPlaylists: [],
      genreAlbums: [],
      matchedLabels: [],
    };
  }

  const moodScores = new Map<string, number>();
  const genreScores = new Map<string, number>();
  const directIds = new Set(featuredPlaylists.map((p) => p.id));

  for (const p of featuredPlaylists) {
    const entry = mgr.playlists[p.id];
    if (!entry) continue;
    for (const m of entry.moods || []) {
      moodScores.set(m.cat, (moodScores.get(m.cat) || 0) + 1);
    }
    for (const g of entry.genres || []) {
      genreScores.set(g, (genreScores.get(g) || 0) + 1);
    }
  }

  const topMoods = [...moodScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k]) => k);
  const topGenres = [...genreScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k]) => k);

  const matchedLabels = [...topGenres, ...topMoods]
    .map((slug) => mgr.categories[slug]?.name || slug)
    .slice(0, 5);

  const siblingPlaylists: YTPlaylistItem[] = [];
  if (topMoods.length || topGenres.length) {
    const moodSet = new Set(topMoods);
    const genreSet = new Set(topGenres);
    const candidates: Array<{
      id: string;
      meta: MgrPlaylistMeta;
      score: number;
    }> = [];

    for (const [id, meta] of Object.entries(mgr.playlists)) {
      if (directIds.has(id)) continue;
      let score = 0;
      for (const m of meta.moods || []) {
        if (moodSet.has(m.cat)) score += moodScores.get(m.cat) || 1;
      }
      for (const g of meta.genres || []) {
        if (genreSet.has(g)) score += genreScores.get(g) || 1;
      }
      if (score > 0) candidates.push({ id, meta, score });
    }

    candidates
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .forEach(({ id, meta }) => {
        siblingPlaylists.push({
          id,
          name: meta.name,
          img: normalizeMgrImg(meta.img),
          author: meta.author || "",
          type: "playlist",
        });
      });
  }

  const genreAlbums: YTAlbumItem[] = [];
  if (topGenres.length) {
    const genreSet = new Set(topGenres);
    const albumCandidates: Array<{
      id: string;
      meta: MgrAlbumMeta;
      score: number;
    }> = [];
    for (const [id, meta] of Object.entries(mgr.albums)) {
      let score = 0;
      for (const g of meta.genres || []) {
        if (genreSet.has(g)) score += genreScores.get(g) || 1;
      }
      if (score > 0) albumCandidates.push({ id, meta, score });
    }
    albumCandidates
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .forEach(({ id, meta }) => {
        genreAlbums.push({
          id,
          name: meta.name,
          img: normalizeMgrImg(meta.img),
          author: meta.author,
          year: meta.year,
          type: "album",
        });
      });
  }

  return {
    featuredPlaylists,
    siblingPlaylists,
    genreAlbums,
    matchedLabels,
  };
}

/**
 * Zero-credit local queueing of Invidious `recommendedVideos` edges + optional
 * metadata in `localStorage`. Harvested in `getStreamData` from any Invidious
 * response (even if format validation or playback later fails), excluding
 * community cache & `/s/:id` echoes. Flushed to `di.scover.workers.dev/related`
 * on boot via `flushPendingRelatedEdges()`.
 */
export function submitRelatedEdges(id: string, data: Invidious): void {
  if (!store.config.discover) return;
  if ((data as { _fromCommunity?: boolean })._fromCommunity) return;
  // Never echo edges returned by the /s/:id fallback back into D1.
  if (!data.proxy) return;
  if (!id || !YOUTUBE_ID_RE.test(id)) return;

  const submitted = new Set(readSubmittedIds());
  if (submitted.has(id)) return;

  const queue = readRelatedQueue();
  if (queue.some((item) => item.id === id)) return;

  const related = (data.recommendedVideos || [])
    .filter(
      (r) =>
        r?.videoId &&
        YOUTUBE_ID_RE.test(r.videoId) &&
        r.videoId !== id &&
        r.lengthSeconds >= 90,
    )
    .slice(0, 12)
    .map((r) => ({
      id: r.videoId,
      title: r.title || "",
      author: r.author || "",
      authorId: r.authorId || r.authorUrl?.slice(9) || "",
      lengthSeconds: Math.max(0, Math.floor(Number(r.lengthSeconds) || 0)),
    }));

  if (!related.length) return;

  const payload: RelatedEdgePayload = {
    id,
    title: data.title || "",
    author: data.author || "",
    authorId: data.authorId || "",
    lengthSeconds: Number(data.lengthSeconds) || 0,
    ...(data.genre ? { genre: data.genre.slice(0, 40) } : {}),
    ...(typeof data.viewCount === "number"
      ? { viewCount: data.viewCount }
      : {}),
    ...(typeof data.likeCount === "number"
      ? { likeCount: data.likeCount }
      : {}),
    ...(typeof data.published === "number"
      ? { published: data.published }
      : {}),
    ...(typeof data.authorVerified === "boolean"
      ? { authorVerified: data.authorVerified }
      : {}),
    ...(typeof data.aiMade === "boolean" ? { aiMade: data.aiMade } : {}),
    related,
  };

  queue.push(payload);
  writeRelatedQueue(queue);
}

let flushingRelated = false;

/**
 * Flush queued `relatedEdges` payloads from `localStorage` to
 * `di.scover.workers.dev/related` on boot. Retains failed entries for retry
 * and stops early on 429/network errors.
 */
export async function flushPendingRelatedEdges(): Promise<void> {
  if (!store.config.discover || flushingRelated) return;
  const queue = readRelatedQueue();
  if (!queue.length) return;

  flushingRelated = true;
  try {
    const submitted = readSubmittedIds();
    const submittedSet = new Set(submitted);
    const remaining: RelatedEdgePayload[] = [];
    let stop = false;
    const BATCH_SIZE = 3;

    for (let i = 0; i < queue.length; i += BATCH_SIZE) {
      if (stop) {
        remaining.push(...queue.slice(i));
        break;
      }

      const batch = queue.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map(async (payload) => {
          if (submittedSet.has(payload.id)) return;
          try {
            const res = await fetch(`${DISCOVER_API}/related`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
              },
              body: JSON.stringify(payload),
            });
            if (res.ok) {
              submittedSet.add(payload.id);
              submitted.push(payload.id);
            } else if (res.status === 400 || res.status === 422) {
              // Drop permanently invalid payloads so they don't block the queue.
            } else {
              if (res.status === 429) stop = true;
              remaining.push(payload);
            }
          } catch {
            stop = true;
            remaining.push(payload);
          }
        }),
      );
    }

    writeSubmittedIds(submitted);
    writeRelatedQueue(remaining);
  } finally {
    flushingRelated = false;
  }
}

/**
 * Fetch 1-hop related videos for a single track from `di.scover.workers.dev/related`
 * (used to populate queue recommendations for community-cached tracks, which omit
 * `recommendedVideos` to stay lightweight).
 */
export async function fetchRelatedVideos(
  id: string,
  limit = 15,
): Promise<RecommendedVideo[]> {
  if (!id || !YOUTUBE_ID_RE.test(id)) return [];
  try {
    const res = await fetch(
      `${DISCOVER_API}/related?id=${encodeURIComponent(id)}&limit=${limit}`,
      { headers: { Accept: "application/json" } },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: RelatedApiItem[] };
    return (data.items || [])
      .filter((item) => Boolean(item?.id && item?.title))
      .map((item) => ({
        videoId: item.id,
        title: item.title || "",
        author: item.author || "",
        authorId: item.authorId || "",
        authorUrl: item.authorId ? `/channel/${item.authorId}` : "",
        lengthSeconds: Math.max(0, Math.floor(Number(item.lengthSeconds) || 0)),
      }));
  } catch {
    return [];
  }
}

export async function fetchRelatedRecommendations(
  seedIds: string[],
  limit = 20,
): Promise<YTItem[]> {
  const valid = Array.from(
    new Set(seedIds.filter((s) => /^[A-Za-z0-9_-]{11}$/.test(s))),
  ).slice(0, 20);
  if (!valid.length) return [];

  try {
    const res = await fetch(
      `${DISCOVER_API}/related?ids=${encodeURIComponent(valid.join(","))}&limit=${limit}`,
      { headers: { Accept: "application/json" } },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: RelatedApiItem[] };
    return (data.items || [])
      .filter((item) => Boolean(item.id && item.title))
      .map((item) => ({
        id: item.id,
        title: item.title || item.id,
        author: item.author || "",
        authorId: item.authorId || "",
        duration: convertSStoHHMMSS(item.lengthSeconds || 0),
        type: item.author?.endsWith(" - Topic")
          ? ("song" as const)
          : ("video" as const),
        context: { src: "collection" as const, id: "recommended" },
      }));
  } catch {
    return [];
  }
}
