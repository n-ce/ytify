import { openDB, type IDBPDatabase } from "idb";
import { lsGetJSON, lsRemove } from "@utils";

const DB_NAME = "idb_catalog";
const DB_VERSION = 1;
const TRACKS_STORE = "tracks";

let dbPromise: Promise<IDBPDatabase | null> | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;

/** Synchronous in-memory mirror of IndexedDB for O(1) UI reads. */
export const memoryTracks = new Map<string, TrackItem>();

// Pre-seed synchronously from legacy localStorage if present so Frame-1 UI
// renders immediately before async IDB hydration finishes.
if (typeof localStorage !== "undefined") {
  const legacy = lsGetJSON<Collection | null>("library_tracks", null);
  if (legacy && typeof legacy === "object") {
    for (const [id, track] of Object.entries(legacy)) {
      if (id && track) memoryTracks.set(id, track);
    }
  }
}

export function getCatalogDB(): Promise<IDBPDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }

  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(TRACKS_STORE)) {
          db.createObjectStore(TRACKS_STORE, { keyPath: "id" });
        }
      },
    }).catch((err) => {
      console.warn("[trackStore] Failed to open idb_catalog:", err);
      dbPromise = null;
      return null;
    });
  }

  return dbPromise;
}

/**
 * Initializes the track store:
 * 1. If legacy `library_tracks` exists in localStorage, migrates it to IDB and removes the key.
 * 2. Otherwise hydrates `memoryTracks` from IDB.
 */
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
      const legacy = lsGetJSON<Collection | null>("library_tracks", null);
      if (
        legacy &&
        typeof legacy === "object" &&
        Object.keys(legacy).length > 0
      ) {
        const tx = db.transaction(TRACKS_STORE, "readwrite");
        const store = tx.objectStore(TRACKS_STORE);
        for (const [id, track] of Object.entries(legacy)) {
          if (id && track) {
            const normalized: TrackItem = { ...track, id };
            memoryTracks.set(id, normalized);
            void store.put(normalized);
          }
        }
        await tx.done;
        lsRemove("library_tracks");
      } else {
        const allTracks = await db.getAll(TRACKS_STORE);
        memoryTracks.clear();
        for (const track of allTracks) {
          if (track?.id) {
            memoryTracks.set(track.id, track);
          }
        }
        if (legacy !== null) {
          lsRemove("library_tracks");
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

/** Whether initial IndexedDB hydration (or fallback) has finished. */
export function isTrackStoreInitialized(): boolean {
  return initialized;
}

/** Synchronously reads a single track from the in-memory cache. */
export function getTrack(id: string): TrackItem | undefined {
  return memoryTracks.get(id);
}

/** Synchronously checks if a track exists in memory. */
export function hasTrack(id: string): boolean {
  return memoryTracks.has(id);
}

/** Synchronously returns all tracks as a dictionary object. */
export function getAllTracks(): Collection {
  const result: Collection = {};
  for (const [id, track] of memoryTracks.entries()) {
    result[id] = track;
  }
  return result;
}

/** Persists a single track to memory and IndexedDB. */
export async function putTrack(track: TrackItem): Promise<void> {
  if (!track?.id) return;
  const entry: TrackItem = { ...track };
  memoryTracks.set(entry.id, entry);

  const db = await getCatalogDB();
  if (!db) return;

  try {
    await db.put(TRACKS_STORE, entry);
  } catch (err) {
    console.warn("[trackStore] Failed to write track to idb:", err);
  }
}

/** Persists multiple tracks to memory and IndexedDB in one transaction. */
export async function putTracks(tracks: TrackItem[]): Promise<void> {
  const valid = tracks.filter((t) => Boolean(t?.id));
  if (valid.length === 0) return;

  const entries = valid.map((t) => ({ ...t }));
  for (const entry of entries) {
    memoryTracks.set(entry.id, entry);
  }

  const db = await getCatalogDB();
  if (!db) return;

  try {
    const tx = db.transaction(TRACKS_STORE, "readwrite");
    const store = tx.objectStore(TRACKS_STORE);
    for (const entry of entries) {
      void store.put(entry);
    }
    await tx.done;
  } catch (err) {
    console.warn("[trackStore] Failed to write tracks batch to idb:", err);
  }
}

/** Deletes tracks from memory and IndexedDB. */
export async function deleteTracks(ids: string[]): Promise<void> {
  if (ids.length === 0) return;

  for (const id of ids) {
    memoryTracks.delete(id);
  }

  const db = await getCatalogDB();
  if (!db) return;

  try {
    const tx = db.transaction(TRACKS_STORE, "readwrite");
    const store = tx.objectStore(TRACKS_STORE);
    for (const id of ids) {
      void store.delete(id);
    }
    await tx.done;
  } catch (err) {
    console.warn("[trackStore] Failed to delete tracks from idb:", err);
  }
}

/** Replaces the entire track store (memory + IndexedDB) atomically. */
export async function replaceAllTracks(tracks: Collection): Promise<void> {
  memoryTracks.clear();
  const entries: TrackItem[] = [];
  for (const [id, track] of Object.entries(tracks)) {
    if (id && track) {
      const entry: TrackItem = { ...track, id };
      memoryTracks.set(id, entry);
      entries.push(entry);
    }
  }

  const db = await getCatalogDB();
  if (!db) return;

  try {
    const tx = db.transaction(TRACKS_STORE, "readwrite");
    const store = tx.objectStore(TRACKS_STORE);
    void store.clear();
    for (const entry of entries) {
      void store.put(entry);
    }
    await tx.done;
  } catch (err) {
    console.warn("[trackStore] Failed to replace idb tracks:", err);
  }
}

/** Clears all tracks from memory and IndexedDB. */
export async function clearTracks(): Promise<void> {
  memoryTracks.clear();
  const db = await getCatalogDB();
  if (!db) return;

  try {
    await db.clear(TRACKS_STORE);
  } catch (err) {
    console.warn("[trackStore] Failed to clear idb tracks:", err);
  }
}
