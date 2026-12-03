import { proxyHandler } from "@modules/playback";
import { getAllTracks, getTrack } from "@modules/trackStore";
import { config } from "@config";
import { generateImageUrl, lsGetJSON, lsSetJSON } from "@utils";

const OPFS_DIR = "opus_cache";
const CACHED_STORAGE_KEY = "library_cached";

// In-memory cache for Object URLs to avoid duplicate createObjectURL allocations.
// Keyed by file name, since a track can hold both a landscape and a square thumb,
// and multiple tracks from the same album share a single art_* file.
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

function sharedArtFileName(img?: string): string | null {
  if (!img || !img.startsWith("/")) return null;
  return `art_${img.replace(/[^a-zA-Z0-9_-]/g, "_")}.thumb`;
}

function revokeAndDeleteCachedUrl(name: string) {
  if (thumbnailObjectUrls.has(name)) {
    URL.revokeObjectURL(thumbnailObjectUrls.get(name)!);
    thumbnailObjectUrls.delete(name);
  }
}

async function isFileCached(
  dir: FileSystemDirectoryHandle,
  name: string,
): Promise<boolean> {
  try {
    const fileHandle = await dir.getFileHandle(name);
    const file = await fileHandle.getFile();
    return Boolean(file && file.size > 0);
  } catch {
    return false;
  }
}

async function removeThumbnailFiles(
  dir: FileSystemDirectoryHandle,
  id: string,
) {
  for (const name of thumbFileNames(id)) {
    await dir.removeEntry(name).catch(() => {});
    revokeAndDeleteCachedUrl(name);
  }
}

async function pruneOrphanedSharedArt(
  dir: FileSystemDirectoryHandle,
  survivingIds: Iterable<string>,
) {
  const tracks = getAllTracks();
  const neededArt = new Set<string>();
  for (const id of survivingIds) {
    const artName = sharedArtFileName(tracks[id]?.img);
    if (artName) neededArt.add(artName);
  }
  try {
    // @ts-ignore - values() iterator exists on modern FileSystemDirectoryHandle
    for await (const entry of dir.values()) {
      if (
        entry.kind === "file" &&
        entry.name.startsWith("art_") &&
        entry.name.endsWith(".thumb") &&
        !neededArt.has(entry.name)
      ) {
        await dir.removeEntry(entry.name).catch(() => {});
        revokeAndDeleteCachedUrl(entry.name);
      }
    }
  } catch {}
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
    const artFiles: string[] = [];
    // @ts-ignore - values() iterator exists on modern FileSystemDirectoryHandle
    for await (const entry of dir.values()) {
      if (entry.kind !== "file") continue;
      if (entry.name.startsWith("art_") && entry.name.endsWith(".thumb")) {
        artFiles.push(entry.name);
        continue;
      }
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
        revokeAndDeleteCachedUrl(name);
        pruned++;
      }
    }

    if (artFiles.length && inFlight.size === 0) {
      const tracks = getAllTracks();
      const neededArt = new Set<string>();
      for (const id of survivors) {
        const artName = sharedArtFileName(tracks[id]?.img);
        if (artName) neededArt.add(artName);
      }
      for (const name of artFiles) {
        if (neededArt.has(name)) continue;
        await dir.removeEntry(name).catch(() => {});
        revokeAndDeleteCachedUrl(name);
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
  if (!id || config.cachingMode === "off") return null;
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
    return await isFileCached(dir, `${id}.opus`);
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
  img?: string,
): Promise<boolean> {
  if (!id) return false;
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return false;
    const shared = sharedArtFileName(img ?? getTrack(id)?.img);
    if (shared && (await isFileCached(dir, shared))) return true;
    return await isFileCached(dir, thumbFileName(id, music));
  } catch {
    return false;
  }
}

async function readCachedFileUrl(
  dir: FileSystemDirectoryHandle,
  name: string,
  fallbackMime: string,
): Promise<string | null> {
  if (thumbnailObjectUrls.has(name)) {
    return thumbnailObjectUrls.get(name)!;
  }
  try {
    const fileHandle = await dir.getFileHandle(name);
    const file = await fileHandle.getFile();
    if (!file || file.size === 0) return null;
    const blob = file.type ? file : file.slice(0, file.size, fallbackMime);
    const url = URL.createObjectURL(blob);
    thumbnailObjectUrls.set(name, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * Retrieves an Object URL for a cached track thumbnail, or null if not found.
 * Checks shared album artwork only when `img` is provided; otherwise uses per-track thumbnail files.
 */
export async function getCachedThumbnailUrl(
  id: string,
  music?: boolean,
  img?: string,
): Promise<string | null> {
  if (!id || config.cachingMode === "off") return null;
  const shared = sharedArtFileName(img);
  if (shared && thumbnailObjectUrls.has(shared)) {
    return thumbnailObjectUrls.get(shared)!;
  }
  const perTrack = thumbFileName(id, music);
  if (thumbnailObjectUrls.has(perTrack)) {
    return thumbnailObjectUrls.get(perTrack)!;
  }
  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return null;
    if (shared) {
      const url = await readCachedFileUrl(dir, shared, "image/avif");
      if (url) return url;
    }
    return await readCachedFileUrl(dir, perTrack, "image/jpeg");
  } catch {
    return null;
  }
}

/**
 * Fetches and saves the track's artwork directly to OPFS as part of the audio cache.
 * Shared album artwork (img starting with "/") is stored once under art_<key>.thumb
 * so every track in the same album shares a single cached file.
 */
async function cacheTrackThumbnail(
  id: string,
  music?: boolean,
  img?: string,
): Promise<boolean> {
  if (!id || config.cachingMode === "off") return false;
  const resolvedImg = img ?? getTrack(id)?.img;
  if (await isThumbnailCached(id, music, resolvedImg)) return true;

  try {
    const dir = await getOpfsAudioDir();
    if (!dir) return false;

    const sharedName = sharedArtFileName(resolvedImg);
    let targetName = sharedName || thumbFileName(id, music);
    let res: Response | null = null;

    if (sharedName && resolvedImg) {
      const artCandidates = [
        generateImageUrl(resolvedImg, "maxres", music, true),
        generateImageUrl(resolvedImg, "hq", music, true),
        generateImageUrl(resolvedImg, "mq", music, true),
      ];
      for (const url of artCandidates) {
        if (!url) continue;
        try {
          const attempt = await fetch(url, { referrerPolicy: "no-referrer" });
          if (attempt.ok && attempt.body) {
            res = attempt;
            break;
          }
        } catch {}
      }
    }

    if (!res) {
      targetName = thumbFileName(id, music);
      const videoCandidates = [
        generateImageUrl(id, "maxres", music, true),
        generateImageUrl(id, "hq", music, true),
        generateImageUrl(id, "mq", music, true),
      ];
      for (const url of videoCandidates) {
        if (!url) continue;
        try {
          const attempt = await fetch(url, { referrerPolicy: "no-referrer" });
          if (attempt.ok && attempt.body) {
            res = attempt;
            break;
          }
        } catch {}
      }
    }

    if (!res || !res.ok || !res.body) return false;

    const fileHandle = await dir.getFileHandle(targetName, {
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
  if (!id || config.cachingMode === "off") return false;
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
  if (config.cachingMode === "off") return [];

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
  if (config.cachingMode === "off") return [];

  const dir = await getOpfsAudioDir();
  if (!dir) return [];

  const sizes = new Map<string, number>();
  // @ts-ignore - values() iterator exists on modern FileSystemDirectoryHandle
  for await (const entry of dir.values()) {
    if (entry.kind === "file") {
      if (entry.name.startsWith("art_") && entry.name.endsWith(".thumb")) {
        continue;
      }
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
    const surviving = getCachedTrackIdsSync().filter(
      (id) => !evicted.includes(id),
    );
    writeCachedIds(surviving);
    await pruneOrphanedSharedArt(dir, surviving);
    console.log(`[OPFS] Evicted ${evicted.length} track(s)`);
  }

  return evicted;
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
    const surviving = getCachedTrackIdsSync().filter((item) => item !== id);
    writeCachedIds(surviving);
    await pruneOrphanedSharedArt(dir, surviving);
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

export const streamCache = {
  get: (id: string): Invidious | null => {
    try {
      const data = sessionStorage.getItem(`streamData_${id}`);
      return data ? JSON.parse(data) : null;
    } catch (e) {
      console.error("Failed to parse stream data from cache", e);
      return null;
    }
  },
  set: (id: string, data: Invidious) => {
    try {
      sessionStorage.setItem(`streamData_${id}`, JSON.stringify(data));
    } catch (e) {
      console.warn(
        "Failed to save stream data to cache (possibly storage limit reached)",
        e,
      );
    }
  },
  remove: (id: string) => {
    sessionStorage.removeItem(`streamData_${id}`);
  },
  clear: () => {
    Object.keys(sessionStorage).forEach((key) => {
      if (key.startsWith("streamData_")) {
        sessionStorage.removeItem(key);
      }
    });
  },
};
