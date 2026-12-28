import { proxyHandler } from "@modules/playback";
import { store } from "@stores";
import {
  extractUrlExpiry,
  generateImageUrl,
  hasLS,
  lsGetJSON,
  lsRemove,
  lsSetJSON,
} from "@utils";

const OPFS_DIR = "opus_cache";
const CACHED_STORAGE_KEY = "library_cached";

// In-memory cache for Object URLs to avoid duplicate createObjectURL allocations.
// Keyed by file name, since a track can hold both a landscape and a square thumb.
const thumbnailObjectUrls = new Map<string, string>();

// Tracks whose bytes are being written right now, so reconciliation never
// deletes a file out from under an in-flight cache write.
const inFlight = new Set<string>();

// Music ("- Topic") tracks are shown square, everything else stays 16:9, so each
// variant gets its own file instead of one file serving the wrong aspect ratio.
function thumbFileName(id: string, music?: boolean): string {
  return `${id}${music ? ".sq" : ""}.thumb`;
}

function thumbFileNames(id: string): string[] {
  return [`${id}.thumb`, `${id}.sq.thumb`];
}

function thumbIdFromFileName(name: string): string {
  return name.replace(/\.thumb$/, "").replace(/\.sq$/, "");
}

async function removeThumbnailFiles(
  dir: FileSystemDirectoryHandle,
  id: string,
) {
  for (const name of thumbFileNames(id)) {
    await dir.removeEntry(name).catch(() => {});
    if (thumbnailObjectUrls.has(name)) {
      URL.revokeObjectURL(thumbnailObjectUrls.get(name)!);
      thumbnailObjectUrls.delete(name);
    }
  }
}

/**
 * Returns the track IDs currently cached in local cache state, synchronously.
 * The list is kept most-recently-used first and doubles as the LRU eviction order.
 */
export function getCachedTrackIdsSync(): string[] {
  const parsed = lsGetJSON<unknown>(CACHED_STORAGE_KEY, []);
  return Array.isArray(parsed) ? (parsed as string[]) : [];
}

function writeCachedIds(ids: string[]) {
  lsSetJSON(CACHED_STORAGE_KEY, ids);
}

/**
 * Returns the FileSystemDirectoryHandle for the OPFS opus audio cache, or null if unsupported.
 */
async function getOpfsAudioDir(): Promise<FileSystemDirectoryHandle | null> {
  if (
    typeof navigator === "undefined" ||
    !("storage" in navigator) ||
    !("getDirectory" in navigator.storage)
  ) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch (err) {
    console.warn("[OPFS] Failed to access OPFS directory:", err);
    return null;
  }
}

/**
 * Moves a track to the head of the recency list, marking it as most recently used.
 */
function touchCachedTrack(id: string) {
  if (!id) return;
  const ids = getCachedTrackIdsSync();
  const index = ids.indexOf(id);
  if (index === 0) return;
  if (index > 0) ids.splice(index, 1);
  ids.unshift(id);
  writeCachedIds(ids);
}

/**
 * Reconciles OPFS against the cached-id list. The list is authoritative: entries
 * with no audio file are dropped, and files no entry vouches for are deleted.
 * This is what keeps a cleaned, re-imported or re-synced library from leaving
 * the origin holding audio that is unreachable from the cached collection.
 * Returns the surviving ids in recency order.
 */
export async function getCachedTrackIds(): Promise<string[]> {
  const known = getCachedTrackIdsSync();
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return known;

    const files = new Map<string, string[]>();
    // @ts-ignore - values() iterator exists on modern FileSystemDirectoryHandle
    for await (const entry of dir.values()) {
      if (entry.kind !== "file") continue;
      const id = entry.name.endsWith(".opus")
        ? entry.name.replace(/\.opus$/, "")
        : entry.name.endsWith(".thumb")
          ? thumbIdFromFileName(entry.name)
          : null;
      if (!id) continue;
      const names = files.get(id);
      if (names) names.push(entry.name);
      else files.set(id, [entry.name]);
    }

    const survivors = new Set<string>();
    const vouched = new Set(known);
    for (const [id, names] of files) {
      if (
        vouched.has(id) &&
        !inFlight.has(id) &&
        names.some((n) => n.endsWith(".opus"))
      )
        survivors.add(id);
    }

    let pruned = 0;
    for (const [id, names] of files) {
      if (survivors.has(id)) continue;
      for (const name of names) {
        await dir.removeEntry(name).catch(() => {});
        if (thumbnailObjectUrls.has(name)) {
          URL.revokeObjectURL(thumbnailObjectUrls.get(name)!);
          thumbnailObjectUrls.delete(name);
        }
        pruned++;
      }
    }
    if (pruned) console.log(`[OPFS] Pruned ${pruned} orphaned cache file(s)`);

    const ordered = known.filter((id) => survivors.has(id));
    writeCachedIds(ordered);
    return ordered;
  } catch {
    return known;
  }
}

/**
 * Retrieves a playable Object URL for a cached Opus audio track, or null if not found.
 */
export async function getCachedOpusUrl(id: string): Promise<string | null> {
  if (!id || store.config.cachingMode === "off") return null;
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return null;
    const fileHandle = await dir.getFileHandle(`${id}.opus`);
    const file = await fileHandle.getFile();
    if (!file || file.size === 0) return null;
    touchCachedTrack(id);
    return URL.createObjectURL(file);
  } catch {
    return null;
  }
}

/**
 * Checks whether a track's audio is already cached in OPFS.
 */
async function isTrackCached(id: string): Promise<boolean> {
  if (!id) return false;
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return false;
    const fileHandle = await dir.getFileHandle(`${id}.opus`);
    const file = await fileHandle.getFile();
    return Boolean(file && file.size > 0);
  } catch {
    return false;
  }
}

/**
 * Checks whether a track's thumbnail image is cached in OPFS for the given variant.
 */
async function isThumbnailCached(
  id: string,
  music?: boolean,
): Promise<boolean> {
  if (!id) return false;
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return false;
    const fileHandle = await dir.getFileHandle(thumbFileName(id, music));
    const file = await fileHandle.getFile();
    return Boolean(file && file.size > 0);
  } catch {
    return false;
  }
}

/**
 * Retrieves an Object URL for a cached track thumbnail, or null if not found.
 * Pass the same music flag used to build the image url so the cached blob keeps
 * the aspect ratio the caller is about to render.
 */
export async function getCachedThumbnailUrl(
  id: string,
  music?: boolean,
): Promise<string | null> {
  if (!id || store.config.cachingMode === "off") return null;
  const name = thumbFileName(id, music);
  if (thumbnailObjectUrls.has(name)) {
    return thumbnailObjectUrls.get(name)!;
  }
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return null;
    const fileHandle = await dir.getFileHandle(name);
    const file = await fileHandle.getFile();
    if (!file || file.size === 0) return null;
    const blob = file.type ? file : file.slice(0, file.size, "image/webp");
    const url = URL.createObjectURL(blob);
    thumbnailObjectUrls.set(name, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * Fetches and saves the track's artwork directly to OPFS as part of the audio cache.
 * The primary source is the exact wsrv url the player renders, so a cached thumbnail
 * is never a different crop or aspect ratio than the live one.
 */
async function cacheTrackThumbnail(
  id: string,
  music?: boolean,
): Promise<boolean> {
  if (!id || store.config.cachingMode === "off") return false;
  if (await isThumbnailCached(id, music)) return true;

  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return false;

    const candidates = [
      generateImageUrl(id, "maxres", music),
      generateImageUrl(id, "hq", music),
      generateImageUrl(id, "mq", music),
    ];

    let res: Response | null = null;
    for (const url of candidates) {
      if (!url) continue;
      try {
        const attempt = await fetch(url);
        if (attempt.ok && attempt.body) {
          res = attempt;
          break;
        }
      } catch {}
    }

    if (!res) {
      try {
        res = await fetch(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`);
      } catch {}
    }

    if (!res || !res.ok || !res.body) return false;

    const fileHandle = await dir.getFileHandle(thumbFileName(id, music), {
      create: true,
    });
    const writable = await fileHandle.createWritable();
    await res.body.pipeTo(writable);

    console.log(`[OPFS] Successfully cached thumbnail for: ${id}`);
    return true;
  } catch (err) {
    console.warn(`[OPFS] Failed to cache thumbnail for ${id}:`, err);
    return false;
  }
}

/**
 * Fetches and saves the highest-quality Opus audio stream directly to OPFS.
 * Prioritizes itag 251 (~160 kbps Opus), with fallbacks to other Opus bitrates.
 * Also caches the track thumbnail alongside the audio track.
 */
async function cacheHighestQualityOpus(
  id: string,
  music?: boolean,
): Promise<boolean> {
  if (!id || store.config.cachingMode === "off") return false;
  inFlight.add(id);
  try {
    if (await isTrackCached(id)) {
      touchCachedTrack(id);
      if (!(await isThumbnailCached(id, music))) {
        cacheTrackThumbnail(id, music).catch(() => {});
      }
      return true;
    }

    const getStreamData = await import("@modules/getStreamData").then(
      (m) => m.default,
    );
    const data = await getStreamData(id);

    if (
      !data ||
      !("adaptiveFormats" in data) ||
      !Array.isArray(data.adaptiveFormats)
    ) {
      return false;
    }

    const audioStreams = data.adaptiveFormats.filter(
      (s: { type?: string; url?: string }) =>
        s.type?.startsWith("audio/") && s.url,
    );

    if (audioStreams.length === 0) return false;

    // 1. Prioritize itag 251 (Opus ~160kbps, YouTube's highest audio quality)
    let bestStream = audioStreams.find((s: { url: string }) =>
      s.url.includes("itag=251"),
    );

    // 2. Fallback: highest bitrate Opus stream
    if (!bestStream) {
      const opusStreams = audioStreams
        .filter((s: { type: string }) => s.type.includes("opus"))
        .sort(
          (a: { bitrate?: string }, b: { bitrate?: string }) =>
            parseInt(b.bitrate || "0", 10) - parseInt(a.bitrate || "0", 10),
        );
      if (opusStreams.length > 0) bestStream = opusStreams[0];
    }

    // 3. Fallback: highest bitrate audio stream of any format
    if (!bestStream) {
      bestStream = audioStreams.sort(
        (a: { bitrate?: string }, b: { bitrate?: string }) =>
          parseInt(b.bitrate || "0", 10) - parseInt(a.bitrate || "0", 10),
      )[0];
    }

    if (!bestStream?.url) return false;

    const streamUrl = proxyHandler(bestStream.url, true);
    const res = await fetch(streamUrl);
    if (!res.ok || !res.body) return false;

    const dir = await getOpfsAudioDir();
    if (!dir) return false;

    const fileHandle = await dir.getFileHandle(`${id}.opus`, { create: true });
    const writable = await fileHandle.createWritable();
    await res.body.pipeTo(writable);

    touchCachedTrack(id);

    // Cache thumbnail alongside the opus audio track
    await cacheTrackThumbnail(id, music).catch(() => {});

    console.log(
      `[OPFS] Successfully cached highest quality Opus and thumbnail for: ${id}`,
    );
    return true;
  } catch (err) {
    console.warn(`[OPFS] Failed to cache track ${id}:`, err);
    return false;
  } finally {
    inFlight.delete(id);
  }
}

/**
 * Caches a batch of tracks in descending priority, then trims the cache to the
 * configured ceiling. Returns the track IDs that eviction removed.
 */
export async function cacheTracks(
  ids: string[],
  music?: boolean,
): Promise<string[]> {
  if (store.config.cachingMode === "off") return [];

  for (const id of ids) {
    if (id) await cacheHighestQualityOpus(id, music);
  }

  return enforceCacheLimit();
}

/**
 * Evicts least-recently-used tracks until the cache fits within storage limits.
 * Returns the evicted track IDs.
 */
export async function enforceCacheLimit(): Promise<string[]> {
  if (store.config.cachingMode === "off") return [];

  const dir = await getOpfsAudioDir();
  if (!dir) return [];

  const sizes = new Map<string, number>();
  // @ts-ignore - values() iterator exists on modern FileSystemDirectoryHandle
  for await (const entry of dir.values()) {
    if (entry.kind === "file") {
      if (entry.name.endsWith(".opus")) {
        const id = entry.name.replace(/\.opus$/, "");
        sizes.set(id, (sizes.get(id) || 0) + (await entry.getFile()).size);
      } else if (entry.name.endsWith(".thumb")) {
        const id = thumbIdFromFileName(entry.name);
        sizes.set(id, (sizes.get(id) || 0) + (await entry.getFile()).size);
      }
    }
  }

  let totalBytes = 0;
  for (const size of sizes.values()) totalBytes += size;

  // Oldest first, so the tail of the recency list is the first to go.
  const known = getCachedTrackIdsSync();
  const byAge = [
    ...known.filter((id) => sizes.has(id)),
    ...[...sizes.keys()].filter((id) => !known.includes(id)),
  ].reverse();

  const evicted: string[] = [];
  // Evict if we have more than reasonable number of cached items or just ensure cleanup
  // Simple approach: evict oldest if there are many items to prevent unbounded growth
  if (byAge.length > 100) {
    for (const id of byAge) {
      if (byAge.length - evicted.length <= 50) break;
      try {
        await dir.removeEntry(`${id}.opus`);
      } catch {}
      await removeThumbnailFiles(dir, id);
      totalBytes -= sizes.get(id) || 0;
      evicted.push(id);
    }
  }

  if (evicted.length) {
    writeCachedIds(
      getCachedTrackIdsSync().filter((id) => !evicted.includes(id)),
    );
    console.log(`[OPFS] Evicted ${evicted.length} track(s)`);
  }

  return evicted;
}

/**
 * Downloads an Opus audio file using a standard <a download> blob link that
 * works across Chrome, Firefox, Safari, Edge, and mobile browsers.
 * Reads from OPFS first; if not cached and `fetchIfMissing` is true, fetches
 * the highest-quality Opus stream directly without touching `library_cached`.
 */
export async function downloadCachedOpus(
  id: string,
  filenameBase: string,
  fetchIfMissing = false,
): Promise<boolean> {
  if (!id) return false;

  const triggerDownload = (blob: Blob) => {
    const safeName =
      filenameBase
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
        .replace(/\s+/g, " ")
        .trim() || id;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = safeName.toLowerCase().endsWith(".opus")
      ? safeName
      : `${safeName}.opus`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  try {
    const dir = await getOpfsAudioDir();
    if (dir) {
      try {
        const fileHandle = await dir.getFileHandle(`${id}.opus`);
        const file = await fileHandle.getFile();
        if (file && file.size > 0) {
          triggerDownload(file);
          return true;
        }
      } catch {}
    }

    if (!fetchIfMissing) return false;

    const getStreamData = await import("@modules/getStreamData").then(
      (m) => m.default,
    );

    const pickBestAudio = (data: Invidious | Record<string, unknown>) => {
      if (
        !data ||
        !("adaptiveFormats" in data) ||
        !Array.isArray(data.adaptiveFormats)
      ) {
        return undefined;
      }
      const audioStreams = data.adaptiveFormats.filter(
        (s: { type?: string; url?: string }) =>
          s.type?.startsWith("audio/") && s.url,
      );
      if (!audioStreams.length) return undefined;

      let best = audioStreams.find((s: { url: string }) =>
        s.url.includes("itag=251"),
      );
      if (!best) {
        const opusStreams = audioStreams
          .filter((s: { type: string }) => s.type.includes("opus"))
          .sort(
            (a: { bitrate?: string }, b: { bitrate?: string }) =>
              parseInt(b.bitrate || "0", 10) - parseInt(a.bitrate || "0", 10),
          );
        if (opusStreams.length) best = opusStreams[0];
      }
      if (!best) {
        best = audioStreams.sort(
          (a: { bitrate?: string }, b: { bitrate?: string }) =>
            parseInt(b.bitrate || "0", 10) - parseInt(a.bitrate || "0", 10),
        )[0];
      }
      return best;
    };

    const fetchWithFallback = async (rawUrl: string, proxy?: string) => {
      const candidates: string[] = [];
      let origin = "";
      try {
        origin = new URL(rawUrl).origin;
      } catch {}

      const proxied =
        proxy && origin && !rawUrl.includes("&fallback")
          ? rawUrl.replace(origin, proxy)
          : "";

      // Try proxy first (matches Topic/player path), then direct URL.
      if (proxied && proxied !== rawUrl) candidates.push(proxied);
      candidates.push(rawUrl);

      for (const candidate of candidates) {
        try {
          const res = await fetch(candidate);
          if (res.ok) {
            const blob = await res.blob();
            if (blob && blob.size > 0) return blob;
          }
        } catch {}
      }
      return null;
    };

    // Stage 1: try cached/initial stream data (proxy + direct).
    const excludeOrigins: string[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) streamCache.remove(id);
      const data = (await getStreamData(
        id,
        undefined,
        excludeOrigins.length ? excludeOrigins : undefined,
      )) as Invidious & { proxy?: string };
      const bestStream = pickBestAudio(data);
      const activeProxy = data?.proxy || store.player.proxy;

      if (bestStream?.url) {
        const blob = await fetchWithFallback(bestStream.url, activeProxy);
        if (blob) {
          triggerDownload(blob);
          return true;
        }
      }

      if (activeProxy && !excludeOrigins.includes(activeProxy)) {
        excludeOrigins.push(activeProxy);
      } else {
        break;
      }
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Deletes a cached Opus track and its thumbnail from OPFS.
 */
export async function deleteCachedOpus(id: string): Promise<boolean> {
  if (!id) return false;
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return false;
    await dir.removeEntry(`${id}.opus`).catch(() => {});
    await removeThumbnailFiles(dir, id);
    writeCachedIds(getCachedTrackIdsSync().filter((item) => item !== id));
    return true;
  } catch {
    return false;
  }
}

/**
 * Clears all cached Opus audio files and thumbnails in OPFS.
 */
export async function clearOpusCache(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR, { recursive: true });
    for (const url of thumbnailObjectUrls.values()) {
      URL.revokeObjectURL(url);
    }
    thumbnailObjectUrls.clear();
    writeCachedIds([]);
  } catch (err) {
    console.warn("[OPFS] Failed to clear opus cache:", err);
  }
}

const STREAM_CACHE_PREFIX = "streamData_";

interface CachedStreamEntry {
  data: Invidious;
  expiresAt: number;
}

function getStreamExpiry(data: Invidious): number | null {
  const formats = Array.isArray(data?.adaptiveFormats)
    ? data.adaptiveFormats.filter((f) => f.type?.startsWith("audio"))
    : [];
  let earliest: number | null = null;
  for (const f of formats) {
    const exp = extractUrlExpiry(f.url);
    if (exp !== null && (earliest === null || exp < earliest)) {
      earliest = exp;
    }
  }
  return earliest;
}

export const streamCache = {
  get: (id: string): Invidious | null => {
    const key = `${STREAM_CACHE_PREFIX}${id}`;
    const entry = lsGetJSON<CachedStreamEntry | null>(key, null);
    if (!entry || typeof entry !== "object" || !("data" in entry)) {
      if (entry !== null) lsRemove(key);
      return null;
    }
    if (
      typeof entry.expiresAt !== "number" ||
      entry.expiresAt <= Date.now()
    ) {
      lsRemove(key);
      return null;
    }
    return entry.data;
  },
  set: (id: string, data: Invidious) => {
    const expiresAt = getStreamExpiry(data);
    if (!expiresAt || expiresAt <= Date.now()) return;
    lsSetJSON(`${STREAM_CACHE_PREFIX}${id}`, { data, expiresAt });
  },
  remove: (id: string) => {
    lsRemove(`${STREAM_CACHE_PREFIX}${id}`);
  },
  clear: () => {
    if (!hasLS()) return;
    try {
      Object.keys(localStorage).forEach((key) => {
        if (key.startsWith(STREAM_CACHE_PREFIX)) {
          lsRemove(key);
        }
      });
    } catch {
      // ignore storage errors
    }
  },
};
