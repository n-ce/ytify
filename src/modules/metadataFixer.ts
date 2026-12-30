import { getTracksMap, syncLibrary } from "@modules/library";
import { putTracks } from "@modules/trackStore";
import { setStore, store } from "@stores";
import { withTopicSuffix } from "@utils";

type FixedMetadata = {
  author: string;
  authorId: string;
  title?: string;
  isSong?: boolean;
  img?: string;
  albumId?: string;
  albumTitle?: string;
};

const CORRUPTED_AUTHORS = new Set([
  "release - topic",
  "release",
  "various artists - topic",
  "various artists",
  "unknown",
]);

function isCorruptedTrack(track: TrackItem): boolean {
  const author = track?.author?.trim().toLowerCase();
  return !author || CORRUPTED_AUTHORS.has(author);
}

/** Resolves missing metadata from the active shard-backed `/catalog` endpoint. */
async function requestCatalogMetadata(
  ids: string[],
): Promise<Record<string, FixedMetadata>> {
  if (ids.length === 0) return {};
  const res = await fetch(`${store.api}/catalog`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) return {};

  const result = (await res.json()) as {
    resolved?: Record<string, FixedMetadata>;
  };
  return result.resolved || {};
}

function applyMetadataFix(track: TrackItem, fixed: FixedMetadata) {
  track.author = fixed.isSong ? withTopicSuffix(fixed.author) : fixed.author;
  if (fixed.authorId) track.authorId = fixed.authorId;
  if (fixed.img) track.img = fixed.img;
  if (fixed.albumId) track.albumId = fixed.albumId;
  if (fixed.albumTitle) track.albumTitle = fixed.albumTitle;
  track.modified = Date.now();
}

/**
 * Runs the self-healing metadata fixer across the local track collection.
 * Step 1: Checks if any sibling track with the same authorId already has a valid author name.
 * Step 2: Falls back to `POST /api/catalog` (Moods & Genres dataset shards).
 */
export async function runMetadataFixer(): Promise<void> {
  const tracksMap = getTracksMap();
  const allIds = Object.keys(tracksMap);
  if (allIds.length === 0) return;

  const corruptedIds = allIds.filter((id) => isCorruptedTrack(tracksMap[id]));
  if (corruptedIds.length === 0) return;

  const updated: TrackItem[] = [];
  let localFixed = 0;
  let backendFixed = 0;

  // Step 1: Cross-reference known valid authors by authorId
  const validByAuthorId = new Map<
    string,
    { author: string; authorId: string }
  >();
  for (const id of allIds) {
    const t = tracksMap[id];
    if (t?.authorId && !isCorruptedTrack(t) && t.author?.trim()) {
      validByAuthorId.set(t.authorId, {
        author: t.author,
        authorId: t.authorId,
      });
    }
  }

  const unresolvedIds: string[] = [];

  for (const id of corruptedIds) {
    const track = tracksMap[id];
    if (track.authorId && validByAuthorId.has(track.authorId)) {
      const match = validByAuthorId.get(track.authorId)!;
      const fixed = { ...track, author: match.author, modified: Date.now() };
      updated.push(fixed);
      localFixed++;
    } else {
      unresolvedIds.push(track.id);
    }
  }

  // Step 2: Query active shard-backed `/catalog` endpoint in batches
  if (unresolvedIds.length > 0) {
    const BATCH_SIZE = 50;
    for (let i = 0; i < unresolvedIds.length; i += BATCH_SIZE) {
      const chunk = unresolvedIds.slice(i, i + BATCH_SIZE);
      try {
        const resolved = await requestCatalogMetadata(chunk);
        for (const [id, fixed] of Object.entries(resolved)) {
          if (tracksMap[id] && fixed.author) {
            const copy = { ...tracksMap[id] };
            applyMetadataFix(copy, fixed);
            updated.push(copy);
            backendFixed++;
          }
        }
      } catch (err) {
        console.warn("[metadataFixer] Batch catalog request failed:", err);
      }
    }
  }

  // Step 3: Persist updated tracks incrementally and queue sync
  if (updated.length > 0) {
    await putTracks(updated);
    setStore((s) => {
      s.libraryUpdated = (s.libraryUpdated || 0) + 1;
    });
    syncLibrary("tracks", updated);
    console.log(
      `[metadataFixer] Repaired ${localFixed} tracks locally and ${backendFixed} tracks via catalog.`,
    );
  }
}

/**
 * Resolves metadata for an individual track on-demand (e.g. during active playback).
 */
export async function fixSingleTrack(track: TrackItem): Promise<TrackItem> {
  if (!isCorruptedTrack(track)) return track;

  try {
    const resolved = await requestCatalogMetadata([track.id]);
    const fixed = resolved[track.id];
    if (fixed?.author) applyMetadataFix(track, fixed);
  } catch (err) {
    console.warn("[metadataFixer] Failed to fix single track metadata:", err);
  }

  return track;
}
