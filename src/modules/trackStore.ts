import { openDB, type IDBPDatabase } from "idb";
import { lsGetJSON, lsRemove, isTopicAuthor, stripTopic } from "@utils";

const DB_NAME = "idb_catalog";
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase | null> | null = null;

// Synchronous in-memory cache for < 0.01ms instant UI dereferencing
export const memoryTracks = new Map<string, TrackItem>();

let initialized = false;
let initPromise: Promise<void> | null = null;

// Pre-seed from legacy localStorage if present for immediate Frame-1 sync access
if (typeof localStorage !== "undefined") {
  const legacy = lsGetJSON<Record<string, TrackItem> | null>(
    "library_tracks",
    null,
  );
  if (legacy && typeof legacy === "object") {
    for (const [id, track] of Object.entries(legacy)) {
      if (id && track) memoryTracks.set(id, track);
    }
  }
}

/**
 * Accesses or opens the persistent idb_catalog database.
 * Returns null if IndexedDB is not supported in the current environment (e.g. SSR / Bun test).
 */
export function getCatalogDB(): Promise<IDBPDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }

  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("tracks")) {
          db.createObjectStore("tracks", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("unsubmitted_ids")) {
          db.createObjectStore("unsubmitted_ids");
        }
      },
    }).catch((err) => {
      console.warn("[trackStore] Failed to open idb_catalog:", err);
      return null;
    });
  }

  return dbPromise;
}

/**
 * Initializes the track store:
 * 1. If legacy `library_tracks` exists in localStorage, migrates it to IndexedDB and purges localStorage.
 * 2. Otherwise hydrates `memoryTracks` from IndexedDB.
 */

/**
 * Normalizes a track: converts legacy "- Topic" songs to artists[] and drops author/authorId.
 */
export function normalizeTrackEntity(track: TrackItem): TrackItem {
  if (!track) return track;
  if (!track.artists?.length && track.author && isTopicAuthor(track.author)) {
    const cleanName = stripTopic(track.author);
    track.artists = [{ name: cleanName, id: track.authorId || undefined }];
    delete track.author;
    delete track.authorId;
  }
  return track;
}

export async function initTrackStore(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const db = await getCatalogDB();
    if (!db) {
      initialized = true;
      return;
    }

    try {
      const legacy = lsGetJSON<Record<string, TrackItem> | null>(
        "library_tracks",
        null,
      );
      if (
        legacy &&
        typeof legacy === "object" &&
        Object.keys(legacy).length > 0
      ) {
        const tx = db.transaction("tracks", "readwrite");
        const store = tx.objectStore("tracks");
        for (const [id, track] of Object.entries(legacy)) {
          if (id && track) {
            const normalized = normalizeTrackEntity(track);
            memoryTracks.set(id, normalized);
            await store.put(normalized);
          }
        }
        await tx.done;
        lsRemove("library_tracks");
        console.log(
          `[trackStore] Migrated ${Object.keys(legacy).length} tracks from localStorage to IndexedDB.`,
        );
      } else {
        const allTracks = await db.getAll("tracks");
        for (const track of allTracks) {
          if (track?.id) {
            const normalized = normalizeTrackEntity(track);
            memoryTracks.set(track.id, normalized);
          }
        }
      }
    } catch (err) {
      console.error("[trackStore] Error initializing track store:", err);
    } finally {
      initialized = true;
    }
  })();

  return initPromise;
}

// Auto-trigger initialization in browser environments
if (typeof window !== "undefined") {
  initTrackStore().catch((err) =>
    console.error("[trackStore] Auto-init failed:", err),
  );
}

/**
 * Synchronously retrieves a single track from the in-memory cache.
 */
export function getTrack(id: string): TrackItem | undefined {
  return memoryTracks.get(id);
}

/**
 * Synchronously retrieves all tracks as a dictionary object for backward compatibility.
 */
export function getAllTracks(): Collection {
  const result: Collection = {};
  for (const [id, track] of memoryTracks.entries()) {
    result[id] = track;
  }
  return result;
}

/**
 * Checks if a track exists in memory.
 */
export function hasTrack(id: string): boolean {
  return memoryTracks.has(id);
}

/**
 * Persists a single track to memory and IndexedDB.
 */
export async function putTrack(track: TrackItem): Promise<void> {
  if (!track?.id) return;
  const normalized = normalizeTrackEntity(track);
  memoryTracks.set(normalized.id, normalized);

  const db = await getCatalogDB();
  if (db) {
    try {
      const tx = db.transaction(["tracks", "unsubmitted_ids"], "readwrite");
      await tx.objectStore("tracks").put(normalized);
      await tx.objectStore("unsubmitted_ids").put(true, normalized.id);
      await tx.done;
    } catch (err) {
      console.warn("[trackStore] Failed to write track to idb:", err);
    }
  }
}

/**
 * Persists multiple tracks to memory and IndexedDB in a single transaction.
 */
export async function putTracks(tracks: TrackItem[]): Promise<void> {
  const valid = tracks.filter((t) => t?.id);
  if (valid.length === 0) return;

  const normalizedTracks: TrackItem[] = [];
  for (const track of valid) {
    const normalized = normalizeTrackEntity(track);
    memoryTracks.set(normalized.id, normalized);
    normalizedTracks.push(normalized);
  }

  const db = await getCatalogDB();
  if (db) {
    try {
      const tx = db.transaction(["tracks", "unsubmitted_ids"], "readwrite");
      const tracksStore = tx.objectStore("tracks");
      const unsubmittedStore = tx.objectStore("unsubmitted_ids");
      for (const track of normalizedTracks) {
        await tracksStore.put(track);
        await unsubmittedStore.put(true, track.id);
      }
      await tx.done;
    } catch (err) {
      console.warn("[trackStore] Failed to write tracks batch to idb:", err);
    }
  }
}

/**
 * Removes tracks from memory and IndexedDB.
 */
export async function deleteTracks(ids: string[]): Promise<void> {
  if (ids.length === 0) return;

  for (const id of ids) {
    memoryTracks.delete(id);
  }

  const db = await getCatalogDB();
  if (db) {
    try {
      const tx = db.transaction("tracks", "readwrite");
      const store = tx.objectStore("tracks");
      for (const id of ids) {
        await store.delete(id);
      }
      await tx.done;
    } catch (err) {
      console.warn("[trackStore] Failed to delete tracks from idb:", err);
    }
  }
}

/**
 * Clears all tracks from memory and IndexedDB.
 */
export async function clearTracks(): Promise<void> {
  memoryTracks.clear();
  const db = await getCatalogDB();
  if (db) {
    try {
      await db.clear("tracks");
    } catch (err) {
      console.warn("[trackStore] Failed to clear idb tracks:", err);
    }
  }
}
