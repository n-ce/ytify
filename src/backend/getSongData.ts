import { YTNodes } from "youtubei.js";
import {
  getClient,
  getVideoId,
  formatThumbnailId,
  stripTopic,
  extractMusicArtists,
} from "./utils.js";
import getCatalog, { resolveAlbumMetadata } from "./getCatalog.js";

export interface ResolvedSongData {
  title: string;
  artists: ArtistCredit[];
  author?: string;
  authorId?: string;
  albumId?: string;
  albumTitle?: string;
  img?: string;
  thumbnailId?: string;
  matchedSongId?: string;
}

const fastCache = new Map<string, ResolvedSongData>();

export function isSquareThumbnail(id?: string): boolean {
  if (!id) return false;
  if (/^[a-zA-Z0-9_-]{11}$/.test(id) || /^\/[a-zA-Z0-9_-]{11}$/.test(id))
    return false;
  if (id.startsWith("/vi/") || id.startsWith("/vi_webp/")) return false;
  return id.startsWith("/");
}

/**
 * Extracts and normalizes metadata from a YouTube Music song list item.
 */
async function extractSongMetadata(
  item: YTNodes.MusicResponsiveListItem,
  targetId: string,
  fallbackAlbum?: { id?: string; title?: string; thumbnailId?: string },
  fallbackArtists?: ArtistCredit[],
): Promise<ResolvedSongData | null> {
  const cleanTitle =
    item.title?.toString() || item.flex_columns?.[0]?.title?.toString() || "";

  let resolvedArtists = extractMusicArtists(item);
  if (resolvedArtists.length === 0 && fallbackArtists?.length) {
    resolvedArtists = fallbackArtists;
  }
  if (resolvedArtists.length === 0) return null;

  const flexRuns =
    item.flex_columns?.[1]?.title?.runs || item.subtitle?.runs || [];
  let flexAlbumTitle = "";
  let flexAlbumId = "";

  if (flexRuns.length > 0) {
    let bulletIndex = 0;
    for (const r of flexRuns as any[]) {
      const text = r.text || "";
      if (text === " • ") {
        bulletIndex++;
        continue;
      }
      if (bulletIndex > 0) {
        const trimmed = text.trim();
        if (
          r.endpoint?.payload?.browseId?.startsWith("MPRE") ||
          r.endpoint?.payload?.browseId?.startsWith("OLAK") ||
          r.endpoint?.payload?.playlistId?.startsWith("OLAK")
        ) {
          flexAlbumTitle = trimmed;
          flexAlbumId =
            r.endpoint.payload.browseId || r.endpoint.payload.playlistId;
        } else if (
          !flexAlbumTitle &&
          bulletIndex === 1 &&
          !r.endpoint?.payload?.browseId?.startsWith("UC")
        ) {
          flexAlbumTitle = trimmed;
        }
      }
    }
  }

  // Album resolution
  let albumId = item.album?.id || flexAlbumId || fallbackAlbum?.id;
  let albumTitle =
    item.album?.name ||
    (item.album as any)?.title ||
    flexAlbumTitle ||
    fallbackAlbum?.title;

  if ((!albumId || !albumTitle) && item.menu?.items) {
    const albumItem = item.menu.items.find(
      (i: any) =>
        i.endpoint?.payload?.playlistId?.startsWith("OLAK") ||
        i.endpoint?.payload?.browseId?.startsWith("MPRE") ||
        i.endpoint?.payload?.browseId?.startsWith("OLAK") ||
        i.icon_type === "ALBUM",
    );
    if (albumItem) {
      albumId =
        albumId ||
        (albumItem as any).endpoint?.payload?.playlistId ||
        (albumItem as any).endpoint?.payload?.browseId;
      albumTitle =
        albumTitle ||
        (albumItem as any).text?.toString() ||
        (albumItem as any).title?.toString();
    }
  }

  const rawThumb = formatThumbnailId(item.thumbnail?.contents?.[0]?.url);
  let thumbnailId = isSquareThumbnail(rawThumb)
    ? rawThumb
    : fallbackAlbum?.thumbnailId;

  // Enrich from Moods-And-Genres-Dataset album metadata if missing albumTitle or thumbnail
  if (albumId && (!albumTitle || !thumbnailId)) {
    const albumMeta = await resolveAlbumMetadata(albumId).catch(() => null);
    if (albumMeta) {
      if (!albumTitle && albumMeta.title) albumTitle = albumMeta.title;
      if (!thumbnailId && albumMeta.thumbnailId) {
        thumbnailId = formatThumbnailId(albumMeta.thumbnailId);
      }
    }
  }

  const img = thumbnailId;
  const matchedSongId = getVideoId(item) || targetId;

  return {
    artists: resolvedArtists,
    title: cleanTitle,
    albumId: albumId || undefined,
    albumTitle: albumTitle || undefined,
    img,
    thumbnailId,
    matchedSongId,
  };
}

/**
 * Resolves metadata specifically for a song by ID using YouTube Music song search,
 * falling back to its known album payload when search does not match the ID directly.
 */
export async function resolveSongData(
  id: string,
  fallback?: ResolvedSongData,
): Promise<ResolvedSongData | null> {
  if (!id) return null;

  try {
    const yt = await getClient();
    let matchedSong: YTNodes.MusicResponsiveListItem | null = null;

    try {
      const results = await yt.music.search(id, { type: "song" });
      const contents = results.songs?.contents || [];

      for (const node of contents) {
        if (node.is(YTNodes.MusicResponsiveListItem)) {
          const item = node.as(YTNodes.MusicResponsiveListItem);
          const vid = getVideoId(item);
          if (vid && vid === id) {
            matchedSong = item;
            break;
          }
        }
      }
    } catch {}

    if (matchedSong) {
      return await extractSongMetadata(matchedSong, id);
    }

    // Fallback: if this track's albumId is known from catalog shards, resolve exact track/title inside its album
    if (fallback?.albumId) {
      try {
        const album = await yt.music.getAlbum(fallback.albumId);
        const header = album.header as any;
        const albumHeaderTitle =
          header?.title?.toString()?.trim() || fallback.albumTitle;
        const rawHeaderThumb = formatThumbnailId(
          header?.thumbnail?.contents?.[0]?.url,
        );
        const albumHeaderThumb = isSquareThumbnail(rawHeaderThumb)
          ? rawHeaderThumb
          : fallback.thumbnailId;
        const albumHeaderArtists = extractMusicArtists(header);
        const fallbackTrackArtists = albumHeaderArtists.length
          ? albumHeaderArtists
          : fallback.artists;
        const albumContents = album.contents || [];
        const normTargetTitle = fallback.title?.trim().toLowerCase();
        for (const node of albumContents) {
          if (!node.is(YTNodes.MusicResponsiveListItem)) continue;
          const item = node.as(YTNodes.MusicResponsiveListItem);
          const vid = getVideoId(item);
          const itemTitle = item.title?.toString().trim().toLowerCase();
          if (
            (vid && vid === id) ||
            (normTargetTitle && itemTitle === normTargetTitle)
          ) {
            return await extractSongMetadata(
              item,
              id,
              {
                id: fallback.albumId,
                title: albumHeaderTitle,
                thumbnailId: albumHeaderThumb,
              },
              fallbackTrackArtists,
            );
          }
        }
      } catch {}
    }

    return null;
  } catch (err) {
    console.error(`[getSongData] Error searching music for ${id}:`, err);
    return null;
  }
}

/**
 * Batch-resolves song data for IDs.
 * First queries Moods-And-Genres-Dataset shards and album files as authoritative source.
 * Falls back to YouTube Music search for unindexed songs or collapsed multi-artist entries.
 */
export async function getSongData(
  ids: string[] | string,
): Promise<{ resolved: Record<string, ResolvedSongData>; failed: string[] }> {
  const idList: string[] = typeof ids === "string" ? [ids] : ids;

  const resolved: Record<string, ResolvedSongData> = {};
  const failed: string[] = [];
  const missingFromMemory: string[] = [];

  // Step 1: Check fast in-memory cache
  for (const id of idList) {
    if (id && fastCache.has(id)) {
      resolved[id] = fastCache.get(id)!;
    } else if (id) {
      missingFromMemory.push(id);
    }
  }

  if (missingFromMemory.length === 0) {
    return { resolved, failed };
  }

  // Step 2: Query Moods-And-Genres-Dataset shards first (zero YouTube API rate limiting)
  let pendingIds: string[] = [];
  const datasetFallback: Record<string, ResolvedSongData> = {};

  try {
    const catalogResult = await getCatalog(missingFromMemory);
    for (const [id, track] of Object.entries(catalogResult.resolved)) {
      if (track.isSong || track.type === "song") {
        const songData: ResolvedSongData = {
          artists: track.artists?.length
            ? track.artists
            : [
                {
                  name: stripTopic(track.author),
                  id: track.authorId || undefined,
                },
              ],
          title: track.title,
          albumId: track.albumId,
          albumTitle: track.albumTitle,
          img: track.img,
          thumbnailId: track.thumbnailId,
          matchedSongId: track.id,
        };

        const hasCommaArtist =
          songData.artists.length === 1 &&
          songData.artists[0].name.includes(",");

        // If dataset has complete metadata (including albumTitle and split artist credits), we are done
        if (songData.albumTitle && !hasCommaArtist) {
          resolved[id] = songData;
          if (fastCache.size > 5000) fastCache.clear();
          fastCache.set(id, songData);
        } else {
          // Keep dataset metadata as fallback in case search fails or rate limits
          datasetFallback[id] = songData;
          pendingIds.push(id);
        }
      }
    }
    for (const id of catalogResult.unresolved) {
      pendingIds.push(id);
    }
  } catch (err) {
    console.warn(
      "[getSongData] Dataset catalog resolution error, falling back to search:",
      err,
    );
    pendingIds = missingFromMemory;
  }

  if (pendingIds.length === 0) {
    return { resolved, failed };
  }

  // Step 3: Resolve remaining items via search with concurrency limit
  const CONCURRENCY = 3;
  for (let i = 0; i < pendingIds.length; i += CONCURRENCY) {
    const slice = pendingIds.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (id) => {
        const fallback = datasetFallback[id];
        const result = await resolveSongData(id, fallback);
        if (result) {
          const fallbackHasCommaArtist =
            fallback?.artists?.length === 1 &&
            fallback.artists[0].name.includes(",");
          const merged: ResolvedSongData = fallback
            ? {
                ...result,
                title: fallback.title || result.title,
                matchedSongId: fallback.matchedSongId || result.matchedSongId,
                albumId: fallback.albumId || result.albumId,
                albumTitle: result.albumTitle || fallback.albumTitle,
                img: fallback.img || result.img,
                thumbnailId: fallback.thumbnailId || result.thumbnailId,
                artists:
                  result.artists?.length &&
                  (result.artists.length > 1 ||
                    fallbackHasCommaArtist ||
                    !fallback.artists?.length)
                    ? result.artists
                    : fallback.artists?.length
                      ? fallback.artists
                      : [],
              }
            : result;

          resolved[id] = merged;
          if (fastCache.size > 5000) fastCache.clear();
          fastCache.set(id, merged);
        } else if (fallback) {
          resolved[id] = fallback;
          if (fastCache.size > 5000) fastCache.clear();
          fastCache.set(id, fallback);
        } else {
          failed.push(id);
        }
      }),
    );
  }

  return { resolved, failed };
}

export default getSongData;
