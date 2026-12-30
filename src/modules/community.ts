import { store } from "@stores";

const COMMUNITY_ENDPOINT = "/api/community";
const TOKEN_KEY = "community_token";
const EXPIRY_SAFETY_BUFFER_SEC = 10 * 60; // 10 minutes
const MAX_TTL_SEC = 6 * 60 * 60; // 6 hours
const FALLBACK_TTL_SEC = 3 * 60 * 60; // 3 hours

export interface CompressedFormat {
  type: string;
  bitrate: string;
  encoding?: string;
  clen?: string;
  resolution?: string;
  quality?: string;
  /** Per-format query params that differ from the shared stub (encoded as query string; object supported for legacy blobs). */
  d: string | Record<string, string>;
}

export interface CompressedStreamStub {
  /** Scheme + host + pathname shared across formats (e.g. https://...googlevideo.com/videoplayback). */
  base: string;
  /** Query params identically shared across all included formats (encoded as query string; object supported for legacy blobs). */
  common: string | Record<string, string>;
  /** Minimal format deltas. */
  formats: CompressedFormat[];
}

export interface CommunityStreamEntry {
  id: string;
  title: string;
  author: string;
  authorId: string;
  lengthSeconds: number;
  proxy: string;
  expiresAt: number;
  stub: CompressedStreamStub;
  genre?: string;
  viewCount?: number;
  likeCount?: number;
  published?: number;
  authorVerified?: boolean;
  aiMade?: boolean;
}

export interface CommunityListItem {
  id: string;
  title: string;
  author: string;
  authorId: string;
  lengthSeconds: number;
  expiresAt: number;
  genre?: string;
  viewCount?: number;
  likeCount?: number;
  published?: number;
  authorVerified?: boolean;
  aiMade?: boolean;
}

export interface CommunityListResponse {
  items: CommunityListItem[];
  credits?: number;
  voucher?: string;
}

/** In-memory index of known unexpired community video IDs for O(1) playback lookup. */
const communityIndex = new Map<string, number>();
let indexLoaded = false;

/** Track IDs already submitted this session to avoid duplicate POSTs on pause/resume. */
const submittedIds = new Set<string>();

export function indexCommunityItems(items: CommunityListItem[]): void {
  const now = Math.floor(Date.now() / 1000);
  communityIndex.clear();
  for (const item of items) {
    if (item.id && item.expiresAt > now) {
      communityIndex.set(item.id, item.expiresAt);
    }
  }
  indexLoaded = true;
}

export function isCommunityIndexLoaded(): boolean {
  return indexLoaded;
}

export function hasCommunityEntry(id: string): boolean {
  const expiresAt = communityIndex.get(id);
  if (!expiresAt) return false;
  if (expiresAt <= Math.floor(Date.now() / 1000)) {
    communityIndex.delete(id);
    return false;
  }
  return true;
}

export function getContributorToken(): string {
  if (typeof localStorage === "undefined") return "";
  try {
    let token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
        "",
      );
      localStorage.setItem(TOKEN_KEY, token);
    }
    return token;
  } catch {
    return "";
  }
}

/**
 * Derive a safe expiration unix timestamp (seconds) from stream URLs' `expire` param.
 */
export function extractStreamExpiry(
  urls: string[],
  nowSec = Math.floor(Date.now() / 1000),
): number {
  let minExpire = Number.POSITIVE_INFINITY;

  for (const raw of urls) {
    try {
      const exp = Number(new URL(raw).searchParams.get("expire"));
      if (Number.isFinite(exp) && exp > nowSec) {
        minExpire = Math.min(minExpire, exp);
      }
    } catch {
      // ignore malformed URL
    }
  }

  const maxAllowed = nowSec + MAX_TTL_SEC;
  if (!Number.isFinite(minExpire)) {
    return nowSec + FALLBACK_TTL_SEC;
  }
  return Math.min(
    Math.max(minExpire - EXPIRY_SAFETY_BUFFER_SEC, 0),
    maxAllowed,
  );
}

/**
 * Diff-compress audio and video adaptiveFormats sharing a base URL into one stub + per-format deltas.
 * Preserves all variants losslessly (including DRC/xtags/dubbed audio and video resolution/quality).
 * Returns null if formats do not share the same origin+pathname or are empty.
 */
export function compressAudioFormats(
  adaptiveFormats: AudioStream[],
): CompressedStreamStub | null {
  const mediaFormats = adaptiveFormats.filter(
    (f) =>
      (f?.type?.startsWith("audio") || f?.type?.startsWith("video")) &&
      typeof f.url === "string" &&
      f.url,
  );
  if (!mediaFormats.length) return null;

  const parsed: Array<{
    format: AudioStream;
    base: string;
    params: Map<string, string>;
  }> = [];

  for (const format of mediaFormats) {
    let url: URL;
    try {
      url = new URL(format.url);
    } catch {
      return null;
    }
    if (url.protocol !== "https:") return null;
    const base = `${url.origin}${url.pathname}`;
    const params = new Map<string, string>();
    url.searchParams.forEach((value, key) => {
      params.set(key, value);
    });
    parsed.push({ format, base, params });
  }

  const base = parsed[0].base;
  if (!parsed.every((p) => p.base === base)) {
    return null;
  }

  const commonParams = new URLSearchParams();
  const firstParams = parsed[0].params;

  for (const [key, value] of firstParams.entries()) {
    if (parsed.every((p) => p.params.get(key) === value)) {
      commonParams.set(key, value);
    }
  }

  const formats: CompressedFormat[] = parsed.map(({ format, params }) => {
    const diffParams = new URLSearchParams();
    for (const [key, value] of params.entries()) {
      if (!commonParams.has(key)) {
        diffParams.set(key, value);
      }
    }
    const entry: CompressedFormat = {
      type: format.type,
      bitrate: String(format.bitrate ?? ""),
      d: diffParams.toString(),
    };
    if (format.encoding) entry.encoding = format.encoding;
    const urlClen = diffParams.get("clen") ?? commonParams.get("clen");
    if (format.clen && format.clen !== urlClen) entry.clen = format.clen;
    if (format.resolution) entry.resolution = format.resolution;
    if (format.quality) entry.quality = format.quality;
    return entry;
  });

  return { base, common: commonParams.toString(), formats };
}

function applyParams(
  target: URLSearchParams,
  source: string | Record<string, string>,
): void {
  if (typeof source === "string") {
    const parsed = new URLSearchParams(source);
    parsed.forEach((v, k) => target.set(k, v));
  } else if (source && typeof source === "object") {
    for (const [k, v] of Object.entries(source)) {
      target.set(k, v);
    }
  }
}

/**
 * Reconstruct full AudioStream[] from a compressed stub.
 * Supports both compact query-string encoding and legacy object encoding.
 */
export function expandAudioFormats(stub: CompressedStreamStub): AudioStream[] {
  return stub.formats.map((f) => {
    const url = new URL(stub.base);
    applyParams(url.searchParams, stub.common);
    applyParams(url.searchParams, f.d);
    const stream: AudioStream = {
      url: url.toString(),
      type: f.type,
      bitrate: f.bitrate,
      encoding: f.encoding || "",
      clen: f.clen || url.searchParams.get("clen") || "",
      resolution: f.resolution || "",
      quality: f.quality || "",
    };
    return stream;
  });
}

export async function fetchCommunityList(): Promise<CommunityListResponse> {
  const token = getContributorToken();
  const res = await fetch(COMMUNITY_ENDPOINT, {
    headers: {
      Accept: "application/json",
      ...(token ? { "X-Community-Token": token } : {}),
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Partial<CommunityListResponse>;
  const items = Array.isArray(data.items) ? data.items : [];
  indexCommunityItems(items);
  return {
    items,
    credits: typeof data.credits === "number" ? data.credits : undefined,
    voucher: data.voucher,
  };
}

export async function lookupCommunityStream(
  id: string,
  signal?: AbortSignal,
  excludeProxies: string[] = [],
  force = false,
): Promise<Invidious | null> {
  // On cold start (before the Community tab has populated the index), still allow
  // a direct lookup so shared ?s=<id> / /s/<id> links and first plays hit CS.
  if (!force && indexLoaded && !hasCommunityEntry(id)) return null;
  try {
    const res = await fetch(
      `${COMMUNITY_ENDPOINT}?id=${encodeURIComponent(id)}`,
      {
        headers: { Accept: "application/json" },
        signal,
      },
    );
    if (!res.ok) return null;
    const entry = (await res.json()) as CommunityStreamEntry | null;
    if (!entry?.stub || !entry.expiresAt) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (entry.expiresAt <= nowSec) {
      communityIndex.delete(id);
      return null;
    }

    if (entry.proxy && excludeProxies.includes(entry.proxy)) {
      return null;
    }

    const adaptiveFormats = expandAudioFormats(entry.stub);
    if (!adaptiveFormats.length) return null;

    const result: Invidious = {
      title: entry.title,
      author: entry.author,
      authorId: entry.authorId,
      lengthSeconds: entry.lengthSeconds,
      proxy: entry.proxy || "",
      adaptiveFormats,
      recommendedVideos: [],
      captions: [],
      liveNow: false,
    };
    Object.defineProperty(result, "_fromCommunity", { value: true });
    return result;
  } catch {
    return null;
  }
}

export async function submitCommunityStream(
  id: string,
  data: Invidious,
  playingSrc: string,
): Promise<void> {
  if (!store.config.communityShare) return;
  if (store.config.invidiousInstance?.trim()) return;
  if ((data as { _fromCommunity?: boolean })._fromCommunity) return;
  if (!id || id.startsWith("nd:")) return;
  if (submittedIds.has(id)) return;
  // Only share verified Invidious extractions when playback actually succeeded proxied.
  if (!data.proxy || !playingSrc.startsWith(data.proxy)) return;

  const mediaFormats = data.adaptiveFormats.filter(
    (f) => f.type?.startsWith("audio") || f.type?.startsWith("video"),
  );
  if (!mediaFormats.some((f) => f.type?.startsWith("audio"))) return;
  const stub = compressAudioFormats(mediaFormats);
  if (!stub) return;

  const expiresAt = extractStreamExpiry(mediaFormats.map((f) => f.url));
  const nowSec = Math.floor(Date.now() / 1000);
  if (expiresAt <= nowSec) return;

  submittedIds.add(id);

  const payload: CommunityStreamEntry = {
    id,
    title: data.title || "",
    author: data.author || "",
    authorId: data.authorId || "",
    lengthSeconds: Number(data.lengthSeconds) || 0,
    proxy: data.proxy,
    expiresAt,
    stub,
    ...(data.genre ? { genre: data.genre.slice(0, 40) } : {}),
    ...(typeof data.viewCount === "number" && Number.isFinite(data.viewCount)
      ? { viewCount: Math.max(0, Math.floor(data.viewCount)) }
      : {}),
    ...(typeof data.likeCount === "number" && Number.isFinite(data.likeCount)
      ? { likeCount: Math.max(0, Math.floor(data.likeCount)) }
      : {}),
    ...(typeof data.published === "number" && Number.isFinite(data.published)
      ? { published: Math.max(0, Math.floor(data.published)) }
      : {}),
    ...(typeof data.authorVerified === "boolean"
      ? { authorVerified: data.authorVerified }
      : {}),
    ...(typeof data.aiMade === "boolean" ? { aiMade: data.aiMade } : {}),
  };

  communityIndex.set(id, expiresAt);

  const token = getContributorToken();
  try {
    await fetch(COMMUNITY_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(token ? { "X-Community-Token": token } : {}),
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Best-effort fire-and-forget contribution
  }
}
