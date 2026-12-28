export function parseDuration(d: string): number {
  const parts = d.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0] * 60;
  return 0;
}

export function convertSStoHHMMSS(seconds: number): string {
  if (seconds < 0) return "";
  if (seconds === Infinity) return "Emergency Mode";
  const hh = Math.floor(seconds / 3600);
  seconds %= 3600;
  const mm = Math.floor(seconds / 60);
  const ss = Math.floor(seconds % 60);
  let mmStr = String(mm);
  let ssStr = String(ss);
  if (mm < 10) mmStr = "0" + mmStr;
  if (ss < 10) ssStr = "0" + ssStr;
  return (hh > 0 ? hh + ":" : "") + `${mmStr}:${ssStr}`;
}

export const idFromURL = (link: string | null): string | undefined =>
  link?.match(
    /(https?:\/\/)?((www\.)?(youtube(-nocookie)?|youtube.googleapis)\.com.*(v\/|v=|vi=|vi\/|e\/|embed\/|user\/.*\/u\/\d+\/)|youtu\.be\/)([_0-9a-z-]+)/i,
  )?.[7];

const pathModifier = (url: string): string =>
  url.includes("=")
    ? "playlists=" + url.split("=")[1]
    : url.slice(1).split("/").join("=");

export const hostResolver = (
  url: string,
  host = typeof location !== "undefined" ? location.origin : "",
): string => {
  const currentOrigin =
    typeof location !== "undefined" ? location.origin : host;
  const isInternal = currentOrigin ? host.includes(currentOrigin) : true;

  return (
    host +
    (isInternal
      ? url.startsWith("/watch?v=nd:")
        ? "?nd=" + url.slice(12)
        : url.startsWith("/watch")
          ? "?s" + url.slice(8)
          : "?" + pathModifier(url)
      : url)
  );
};

export function shuffle<T>(array: T[]): T[] {
  let currentIndex = array.length;

  while (currentIndex !== 0) {
    const randomIndex = Math.floor(Math.random() * currentIndex);
    currentIndex--;
    [array[currentIndex], array[randomIndex]] = [
      array[randomIndex],
      array[currentIndex],
    ];
  }
  return array;
}

export function reorderItem<T>(
  list: T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/** Picks the first candidate that is safe to hand to the artwork pipeline. */
export function pickImage(
  ...candidates: Array<string | null | undefined>
): string {
  return (
    candidates.find(
      (candidate): candidate is string =>
        Boolean(candidate) && !candidate!.includes("maxresdefault"),
    ) || ""
  );
}

export function generateImageUrl(id: string, res: string, music?: boolean) {
  if (!id || id.includes("maxresdefault")) return "";
  if (/^https?:\/\//.test(id)) return id;
  const proxy = "https://wsrv.nl?url=https://";
  let suffix = "";
  let prefix = "";
  const cleanId =
    id.startsWith("/") && /^\/[a-zA-Z0-9_-]{11}$/.test(id) ? id.slice(1) : id;
  if (cleanId.startsWith("/")) {
    const s = res === "mq" ? "180" : /^\d+$/.test(res) ? res : "360";
    if (music) {
      prefix = `yt3.googleusercontent.com${cleanId}=s720`;
      suffix = `&output=webp&w=${s}&h=${s}&fit=cover`;
    } else {
      prefix = `yt3.googleusercontent.com${cleanId}=s720-c-k-c0x00ffffff-no-rj`;
      suffix = `&output=webp&w=${s}`;
    }
  } else {
    const quality = res || "hq";
    prefix = `i.ytimg.com/vi_webp/${cleanId}/${quality}default.webp`;
    if (music) {
      const s = res === "mq" ? "180" : "720";
      suffix = `&w=${s}&h=${s}&fit=cover`;
    }
  }
  return proxy + prefix + suffix;
}

export type SortBy = "modified" | "name" | "artist" | "duration";

/**
 * Orders saved library headers (playlists, albums). Items are appended when
 * saved, so "modified" is newest-first while "name" is ascending alphabetical.
 */
export function sortLibraryItems<T extends { name: string }>(
  items: T[],
  sortBy: "name" | "modified",
): T[] {
  const sorted = [...items];
  if (sortBy === "name") {
    sorted.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    sorted.reverse();
  }
  return sorted;
}

export function sortCollection(
  list: TrackItem[],
  sortBy: SortBy,
  sortOrder: "asc" | "desc",
): TrackItem[] {
  const listToSort = [...list];

  if (sortBy === "modified") {
    return sortOrder === "asc" ? listToSort.reverse() : listToSort;
  }

  listToSort.sort((a, b) => {
    let result = 0;
    switch (sortBy) {
      case "name":
        result = a.title.localeCompare(b.title);
        break;
      case "artist":
        result = (a.author || "").localeCompare(b.author || "");
        break;
      case "duration":
        result = parseDuration(a.duration) - parseDuration(b.duration);
        break;
    }
    return sortOrder === "asc" ? result : -result;
  });

  return listToSort;
}

/**
 * Extracts the expiration timestamp (in ms) from a media URL's `expire` query
 * parameter (Unix epoch seconds). Returns null if absent or invalid.
 */
export function extractUrlExpiry(url?: string): number | null {
  if (!url) return null;
  try {
    const expire = new URL(url).searchParams.get("expire");
    if (!expire) return null;
    const seconds = Number(expire);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return seconds * 1000;
  } catch {
    return null;
  }
}

/* localStorage helpers - safe, guarded boundary for persisted state */

export function hasLS(): boolean {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

export function lsGet(key: string): string | null {
  if (!hasLS()) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function lsGetJSON<T>(key: string, fallback: T): T {
  if (!hasLS()) return fallback;
  try {
    const value = localStorage.getItem(key);
    if (value === null) return fallback;
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function lsSet(key: string, value: string): void {
  if (!hasLS()) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore quota/security errors */
  }
}

export function lsSetJSON(key: string, value: unknown): void {
  try {
    lsSet(key, JSON.stringify(value));
  } catch {
    /* ignore serialization errors */
  }
}

export function lsRemove(key: string): void {
  if (!hasLS()) return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Every localStorage key that starts with `prefix`, in storage order. */
export function lsKeys(prefix = ""): string[] {
  if (!hasLS()) return [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}

/* Saved playback progress with 7-day expiry */

const PROGRESS_KEY = "savedProgress";
export const PROGRESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type SavedProgressEntry = { t: number; savedAt: number };
type SavedProgressMap = Record<string, SavedProgressEntry>;

function readPrunedProgress(now = Date.now()): {
  map: SavedProgressMap;
  changed: boolean;
} {
  const raw = lsGetJSON<SavedProgressMap>(PROGRESS_KEY, {});
  const map: SavedProgressMap = {};
  let changed = false;

  if (raw && typeof raw === "object") {
    for (const [id, entry] of Object.entries(raw)) {
      if (
        entry &&
        typeof entry.t === "number" &&
        Number.isFinite(entry.t) &&
        entry.t > 0 &&
        typeof entry.savedAt === "number" &&
        now - entry.savedAt < PROGRESS_TTL_MS
      ) {
        map[id] = entry;
      } else {
        changed = true;
      }
    }
  }

  return { map, changed };
}

function writeProgressMap(map: SavedProgressMap): void {
  if (Object.keys(map).length === 0) lsRemove(PROGRESS_KEY);
  else lsSetJSON(PROGRESS_KEY, map);
}

export function getSavedProgress(id: string, now = Date.now()): number | null {
  if (!id) return null;
  const { map, changed } = readPrunedProgress(now);
  if (changed) writeProgressMap(map);
  return map[id]?.t ?? null;
}

export function setSavedProgress(
  id: string,
  seconds: number,
  now = Date.now(),
): void {
  if (!id) return;
  const t = Math.floor(seconds);
  const { map } = readPrunedProgress(now);
  if (!Number.isFinite(t) || t <= 0) {
    delete map[id];
  } else {
    map[id] = { t, savedAt: now };
  }
  writeProgressMap(map);
}

export function removeSavedProgress(id: string, now = Date.now()): void {
  if (!id) return;
  const { map, changed } = readPrunedProgress(now);
  if (id in map) {
    delete map[id];
    writeProgressMap(map);
  } else if (changed) {
    writeProgressMap(map);
  }
}

/* Array helpers */

export function unique<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

/* Text helpers */

/** Case/diacritic-insensitive form used for local search and grouping. */
export function normalizeText(value?: string): string {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** True for both "Artist - Topic" and the compact "Artist- Topic" variant. */
export function isTopicAuthor(author?: string): boolean {
  return /-\s*Topic$/i.test(author || "");
}

/** Strips a trailing "- Topic" suffix. Non-topic authors pass through trimmed. */
export function stripTopic(author?: string): string {
  return (author || "").replace(/\s*-\s*Topic$/i, "").trim();
}

/** Normalizes an author name to exactly one " - Topic" suffix. */
export function withTopicSuffix(author?: string): string {
  const name = (author || "").trim();
  if (!name) return "";
  return isTopicAuthor(name)
    ? name.replace(/\s*-\s*Topic$/i, " - Topic")
    : `${name} - Topic`;
}

/** Stable grouping key for an author, ignoring topic suffix, diacritics and case. */
export function normalizeAuthorKey(author?: string): string {
  return normalizeText(stripTopic(author));
}

/**
 * Selects and orders the artists shown by the favorites shelf.
 *
 * Only `- Topic` authors with an `authorId` qualify, and an artist needs at
 * least two favorites. Ranking combines representation and recency: the
 * favorites array is newest-first, so each track adds `1 / (1 + index / 30)`.
 * The top `limit` artists are then re-sorted in collection order (lowest
 * position first), which is also the order callers must pass them to APIs.
 */
export function rankFavoriteArtists(
  items: readonly TrackItem[] | undefined,
  limit = 10,
): Channel[] {
  const RANK_DECAY = 30;
  const byAuthor: Record<
    string,
    { count: number; score: number; best: number; name: string; img?: string }
  > = {};

  (items || []).forEach((track, index) => {
    if (!track?.authorId || !isTopicAuthor(track.author)) return;

    const prev = byAuthor[track.authorId];
    byAuthor[track.authorId] = {
      count: (prev?.count || 0) + 1,
      score: (prev?.score || 0) + 1 / (1 + index / RANK_DECAY),
      best: prev ? Math.min(prev.best, index) : index,
      name: stripTopic(track.author) || prev?.name || "",
      img: (track as any).img || prev?.img || "",
    };
  });

  return Object.entries(byAuthor)
    .filter(([, info]) => info.count > 1)
    .sort(
      ([, a], [, b]) =>
        b.score - a.score || b.count - a.count || a.best - b.best,
    )
    .slice(0, limit)
    .sort(([, a], [, b]) => a.best - b.best)
    .map(([id, info]) => ({
      id,
      name: info.name,
      img: info.img || "",
      type: "artist",
    }));
}

/* Misc */

export function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

/** Triggers a client-side file download of JSON data compatible with iOS Safari and desktop browsers. */
export function downloadJSON(filename: string, data: unknown): void {
  const content =
    typeof data === "string" ? data : JSON.stringify(data, undefined, 2);
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
