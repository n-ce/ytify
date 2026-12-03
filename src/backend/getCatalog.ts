import {
  convertSStoHHMMSS,
  formatDuration,
  formatThumbnailId,
  getShardName,
  stripTopic,
  unique,
} from "./utils.js";

export interface CatalogTrack {
  id: string;
  title: string;
  author: string;
  authorId: string;
  duration: string;
  durationSeconds: number;
  type: "song" | "video";
  isSong: boolean;
  img?: string;
  thumbnailId?: string;
  albumId?: string;
  albumTitle?: string;
  artists?: Array<{ name: string; id?: string }>;
  source: "catalog_shard";
}

export interface CatalogResolveResult {
  resolved: Record<string, CatalogTrack>;
  unresolved: string[];
}

export { getShardName };

const DATASET_BASE_URL =
  "https://raw.githubusercontent.com/n-ce/Moods-And-Genres-Dataset/main/data";

const shardCache = new Map<string, Promise<Record<string, any>>>();
let albumsCache = new Map<string, Promise<Record<string, any>>>();

export function clearCatalogCacheForTests(): void {
  shardCache.clear();
  albumsCache.clear();
}

async function fetchJson<T>(
  relativePath: string,
  env?: { CATALOG_BASE_URL?: string },
): Promise<T | null> {
  const base = (env?.CATALOG_BASE_URL || DATASET_BASE_URL).replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/${relativePath.replace(/^\/+/, "")}`);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

function loadTrackShard(
  shard: string,
  env?: { CATALOG_BASE_URL?: string },
): Promise<Record<string, any>> {
  const key = `tracks/${shard}`;
  let pending = shardCache.get(key);
  if (!pending) {
    pending = fetchJson<Record<string, any>>(`${key}.json`, env).then(
      (data) => {
        if (!data) shardCache.delete(key);
        return data || {};
      },
      () => {
        shardCache.delete(key);
        return {};
      },
    );
    shardCache.set(key, pending);
  }
  return pending;
}

export function loadAlbumFile(
  type: "MPREb_" | "OLAK5uy_",
  env?: { CATALOG_BASE_URL?: string },
): Promise<Record<string, any>> {
  const key = `${type}.json`;
  let pending = albumsCache.get(key);
  if (!pending) {
    pending = fetchJson<Record<string, any>>(key, env).then(
      (data) => {
        if (!data) albumsCache.delete(key);
        return data || {};
      },
      () => {
        albumsCache.delete(key);
        return {};
      },
    );
    albumsCache.set(key, pending);
  }
  return pending;
}

export async function resolveAlbumMetadata(
  albumId?: string,
  env?: { CATALOG_BASE_URL?: string },
): Promise<{ title?: string; thumbnailId?: string } | null> {
  if (!albumId) return null;

  if (albumId.startsWith("MPREb_")) {
    const stripped = albumId.slice("MPREb_".length);
    const mpre = await loadAlbumFile("MPREb_", env);
    const album = mpre[stripped] || mpre[albumId];
    if (album) return { title: album.title, thumbnailId: album.thumbnailId };
  } else if (albumId.startsWith("OLAK5uy_")) {
    const stripped = albumId.slice("OLAK5uy_".length);
    const olak = await loadAlbumFile("OLAK5uy_", env);
    const album = olak[stripped] || olak[albumId];
    if (album) return { title: album.title, thumbnailId: album.thumbnailId };
  } else {
    // Try both
    const olak = await loadAlbumFile("OLAK5uy_", env);
    if (olak[albumId]) {
      return {
        title: olak[albumId].title,
        thumbnailId: olak[albumId].thumbnailId,
      };
    }
    const mpre = await loadAlbumFile("MPREb_", env);
    if (mpre[albumId]) {
      return {
        title: mpre[albumId].title,
        thumbnailId: mpre[albumId].thumbnailId,
      };
    }
  }

  return null;
}

function toTrack(
  id: string,
  raw: any,
  isSong: boolean,
  albumTitle?: string,
  albumThumbId?: string,
): CatalogTrack {
  const durationSeconds = raw.duration || 0;
  const duration = formatDuration(
    raw.durationStr ||
      (durationSeconds ? convertSStoHHMMSS(durationSeconds) : "00:00"),
  );
  const track: CatalogTrack = {
    id: raw.id || id,
    title: raw.title || "Unknown",
    author: stripTopic(raw.author || "Unknown"),
    authorId: raw.authorId || "",
    duration,
    durationSeconds,
    type: isSong ? "song" : "video",
    isSong,
    source: "catalog_shard",
  };

  if (isSong) {
    const thumb = raw.thumbnailId || albumThumbId;
    if (thumb) {
      track.thumbnailId = thumb;
      track.img = formatThumbnailId(thumb);
    }
    if (raw.albumId) track.albumId = raw.albumId;
    if (albumTitle) track.albumTitle = albumTitle;

    if (Array.isArray(raw.artists) && raw.artists.length > 0) {
      track.artists = raw.artists;
    } else if (raw.author) {
      const cleanAuthor = stripTopic(raw.author);
      track.artists = [{ name: cleanAuthor, id: raw.authorId || undefined }];
    }
    delete (track as any).author;
    delete (track as any).authorId;
  }

  return track;
}

/**
 * Resolves track IDs against Moods-And-Genres-Dataset shards (tracks/{shard}.json).
 * Fetches directly from the online repository with in-memory promise caching.
 */
export default async function getCatalog(
  rawIds: string[],
  env?: { CATALOG_BASE_URL?: string },
): Promise<CatalogResolveResult> {
  const ids = unique(
    rawIds
      .map((id) => (typeof id === "string" ? id.trim() : ""))
      .filter(Boolean),
  );
  const resolved: Record<string, CatalogTrack> = {};
  const unresolved: string[] = [];

  if (ids.length === 0) {
    return { resolved, unresolved };
  }

  const shardMap = new Map<string, string[]>();
  for (const id of ids) {
    const shard = getShardName(id);
    const list = shardMap.get(shard);
    if (list) list.push(id);
    else shardMap.set(shard, [id]);
  }

  await Promise.all(
    Array.from(shardMap.entries()).map(async ([shard, shardIds]) => {
      const trackShard = await loadTrackShard(shard, env);

      for (const id of shardIds) {
        const item = trackShard[id];
        if (item) {
          const isSong = item.type === "song" || Boolean(item.albumId);
          let albumTitle: string | undefined;
          let albumThumbId: string | undefined;

          if (isSong && item.albumId) {
            const albumInfo = await resolveAlbumMetadata(item.albumId, env);
            if (albumInfo) {
              albumTitle = albumInfo.title;
              albumThumbId = albumInfo.thumbnailId;
            }
          }

          resolved[id] = toTrack(id, item, isSong, albumTitle, albumThumbId);
        } else {
          unresolved.push(id);
        }
      }
    }),
  );

  return { resolved, unresolved };
}
