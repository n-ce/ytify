import { getTracksMap, syncLibrary } from "@modules/library";
import { putTracks } from "@modules/trackStore";
import { setStore, store, listStore, setListStore } from "@stores";
import {
  isTrackMusic,
  hasCollapsedArtists,
  isValidSongDataMatch,
} from "@utils";

type FixedMetadata = {
  author?: string;
  authorId?: string;
  artists?: ArtistCredit[];
  cleanArtist?: string;
  title?: string;
  albumId?: string;
  albumTitle?: string;
  img?: string;
  matchedSongId?: string;
};

const CORRUPTED_AUTHORS = new Set([
  "release - topic",
  "release",
  "various artists - topic",
  "various artists",
  "unknown",
]);

const attemptedHealIds = new Set<string>();

function isCorruptedTrack(track: TrackItem): boolean {
  if (track?.artists?.length) return false;
  const author = track?.author?.trim().toLowerCase();
  return !author || CORRUPTED_AUTHORS.has(author);
}

function needsMetadataRepair(track: TrackItem): boolean {
  if (isCorruptedTrack(track)) return true;
  // If it's an official music release but missing albumId, albumTitle, cover art, or has collapsed multi-artist text
  if (
    isTrackMusic(track) &&
    (!track.albumId ||
      !track.albumTitle ||
      !track.img ||
      hasCollapsedArtists(track))
  ) {
    return true;
  }
  return false;
}

async function requestSongData(
  ids: string[],
): Promise<Record<string, FixedMetadata>> {
  if (ids.length === 0) return {};
  const res = await fetch(
    `${store.api}/songdata?ids=${encodeURIComponent(ids.join(","))}`,
  );
  if (!res.ok) return {};

  const result = (await res.json()) as {
    resolved?: Record<string, FixedMetadata>;
  };
  return result.resolved || {};
}

function applyMetadataFix(track: TrackItem, fixed: FixedMetadata): boolean {
  if (!isValidSongDataMatch(track, fixed)) return false;

  let changed = false;
  if (fixed.artists?.length) {
    const shouldUpgradeArtists =
      !track.artists?.length ||
      fixed.artists.length > track.artists.length ||
      track.artists.some((a, i) => !a.id && Boolean(fixed.artists![i]?.id));
    if (shouldUpgradeArtists) {
      track.artists = fixed.artists;
      delete track.author;
      delete track.authorId;
      changed = true;
    }
  } else if (fixed.author && !track.artists?.length) {
    const cleanAuthor = fixed.author.replace(/\s*-\s*Topic$/i, "").trim();
    if (cleanAuthor && cleanAuthor !== track.author) {
      track.author = cleanAuthor;
      changed = true;
    }
    if (fixed.authorId && fixed.authorId !== track.authorId) {
      track.authorId = fixed.authorId;
      changed = true;
    }
  }
  if (fixed.title && (!track.title || track.title === track.id)) {
    track.title = fixed.title;
    changed = true;
  }
  if (fixed.albumId && !track.albumId) {
    track.albumId = fixed.albumId;
    changed = true;
  }
  if (fixed.albumTitle && !track.albumTitle) {
    track.albumTitle = fixed.albumTitle;
    changed = true;
  }
  if (fixed.img && !track.img) {
    track.img = fixed.img;
    changed = true;
  }
  if (changed) track.modified = Date.now();
  return changed;
}

/**
 * Runs the self-healing metadata fixer across the local track collection.
 * Step 1: Checks if any sibling track with the same authorId already has a valid author name.
 * Step 2: Falls back to the backend YouTube Music / Dataset API for remaining unresolved or incomplete tracks.
 */
export async function runMetadataFixer(): Promise<void> {
  const tracksMap = getTracksMap();
  const allIds = Object.keys(tracksMap);
  if (allIds.length === 0) return;

  const candidateIds = allIds.filter((id) =>
    needsMetadataRepair(tracksMap[id]),
  );
  if (candidateIds.length === 0) return;

  let localFixed = 0;
  let backendFixed = 0;
  const changedTracks = new Map<string, TrackItem>();

  // Step 1: Build a local cross-reference map of known valid authors by authorId
  const validByAuthorId = new Map<
    string,
    { author: string; authorId: string; artists?: ArtistCredit[] }
  >();
  for (const id of allIds) {
    const t = tracksMap[id];
    if (
      t?.authorId &&
      !isCorruptedTrack(t) &&
      (t.author?.trim() || t.artists?.length)
    ) {
      validByAuthorId.set(t.authorId, {
        author: t.author || "",
        authorId: t.authorId,
        artists: t.artists,
      });
    }
  }

  const unresolvedIds: string[] = [];

  for (const id of candidateIds) {
    const track = tracksMap[id];
    if (
      isCorruptedTrack(track) &&
      track.authorId &&
      validByAuthorId.has(track.authorId)
    ) {
      const match = validByAuthorId.get(track.authorId)!;
      if (match.artists?.length) {
        track.artists = match.artists;
        delete track.author;
        delete track.authorId;
      } else {
        track.author = match.author;
      }
      track.modified = Date.now();
      changedTracks.set(id, track);
      localFixed++;
    } else {
      unresolvedIds.push(track.id);
    }
  }

  // Step 2: Query backend /songdata API in batches (utilizes Moods & Genres dataset + YTM fallback)
  if (unresolvedIds.length > 0) {
    const BATCH_SIZE = 15;
    for (let i = 0; i < unresolvedIds.length; i += BATCH_SIZE) {
      const chunk = unresolvedIds.slice(i, i + BATCH_SIZE);
      try {
        const resolved = await requestSongData(chunk);
        for (const [id, fixed] of Object.entries(resolved)) {
          if (
            tracksMap[id] &&
            (fixed.author ||
              fixed.artists?.length ||
              fixed.albumId ||
              fixed.img) &&
            applyMetadataFix(tracksMap[id], fixed)
          ) {
            changedTracks.set(id, tracksMap[id]);
            backendFixed++;
          }
        }
      } catch (err) {
        console.warn("[metadataFixer] Batch metadata request failed:", err);
      }
    }
  }

  // Step 3: Persist updates and signal reactive stores
  if (changedTracks.size > 0) {
    await putTracks([...changedTracks.values()]);
    setStore("libraryUpdated", (c) => (c || 0) + 1);
    syncLibrary("schedule");
    console.log(
      `[metadataFixer] Repaired ${localFixed} tracks locally and ${backendFixed} tracks via backend.`,
    );
  }
}

/**
 * Resolves metadata for an individual track on-demand (e.g. during active playback).
 */
export async function fixSingleTrack(track: TrackItem): Promise<TrackItem> {
  if (!needsMetadataRepair(track)) return track;

  try {
    const resolved = await requestSongData([track.id]);
    const fixed = resolved[track.id];
    if (fixed && (fixed.author || fixed.artists?.length || fixed.albumId))
      applyMetadataFix(track, fixed);
  } catch (err) {
    console.warn("[metadataFixer] Failed to fix single track metadata:", err);
  }

  return track;
}

/**
 * Dynamically resolves and patches missing metadata (album, cover, artists) for specific tracks.
 * Deduplicates attempts per session and patches active list items in-place without reloading the view.
 */
export async function healTracks(
  ids: string[],
  collectionName?: string,
): Promise<void> {
  const targetIds = ids.filter((id) => id && !attemptedHealIds.has(id));
  if (targetIds.length === 0) return;
  targetIds.forEach((id) => attemptedHealIds.add(id));

  const tracksMap = getTracksMap();
  const changedTracks: TrackItem[] = [];
  const BATCH_SIZE = 15;

  for (let i = 0; i < targetIds.length; i += BATCH_SIZE) {
    const chunk = targetIds.slice(i, i + BATCH_SIZE);
    try {
      const resolved = await requestSongData(chunk);
      for (const [id, fixed] of Object.entries(resolved)) {
        let trk = tracksMap[id];
        if (!trk) {
          if (!isValidSongDataMatch({ id }, fixed)) continue;
          trk = { id, title: fixed.title || id, duration: "00:00" };
          tracksMap[id] = trk;
          applyMetadataFix(trk, fixed);
          changedTracks.push(trk);
        } else if (applyMetadataFix(trk, fixed)) {
          changedTracks.push(trk);
        }
      }
    } catch (err) {
      console.warn("[metadataFixer] Failed to heal tracks batch:", err);
    }
  }

  if (changedTracks.length === 0) return;

  await putTracks(changedTracks);
  setStore("libraryUpdated", (c) => (c || 0) + 1);

  if (
    collectionName &&
    listStore.type === "collection" &&
    listStore.id === collectionName
  ) {
    const patchedMap = new Map(changedTracks.map((t) => [t.id, t]));
    setListStore("list", (list) =>
      list.map((item) => {
        const next = patchedMap.get(item.id);
        if (!next) return item;
        return {
          ...item,
          ...next,
          subtext: next.albumTitle || item.subtext || "",
          type: (next.artists?.length ? "song" : item.type || "video") as
            "song" | "video",
        };
      }),
    );
  }
}
