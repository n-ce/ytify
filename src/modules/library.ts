import {
  store,
  setStore,
  t,
  updateParam,
  openSubView,
  resetList,
  setConfig,
} from "@stores";
import { type CachingMode } from "@config";
import {
  sortCollection,
  type SortBy,
  lsGetJSON,
  lsSetJSON,
  lsRemove,
  lsKeys,
  isTopicAuthor,
} from "@utils";
import {
  cacheTracks,
  clearOpusCache,
  deleteCachedOpus,
  enforceCacheLimit,
  getCachedTrackIdsSync,
} from "@modules/audioCache";
import {
  deleteTracks,
  getAllTracks,
  getTrack,
  isTrackStoreInitialized,
  putTrack,
  putTracks,
  replaceAllTracks,
} from "@modules/trackStore";
import type { CollectionOp, ListKey, ListOp } from "@modules/cloudSync";

/** The OPFS-backed "Cached" collection. Device-local: it never syncs. */
export const CACHED_COLLECTION = "cached";
const MAX_HISTORY_SIZE = 1000;

/** Collections that are not user-managed localStorage collection lists. */
const PSEUDO_COLLECTIONS = [CACHED_COLLECTION];

/** localStorage `library_` keys that hold something other than a collection list. */
const NON_COLLECTION_KEYS = [
  "channels",
  "playlists",
  "tracks",
  "meta",
  "albums",
  "frequently_played",
];

/**
 * Built-in collections: seeded into localStorage on a fresh install and pinned
 * to the top of the library in this order.
 */
const RESERVED_ORDER = ["history", "favorites", "liked", "listenLater"];

/** Reserved collections always render with a fixed icon and translated label. */
export const RESERVED_COLLECTIONS: Record<
  string,
  readonly [icon: string, label: TranslationKeys]
> = {
  history: ["ri-memories-fill", "library_history"],
  favorites: ["ri-heart-fill", "library_favorites"],
  listenLater: ["ri-calendar-schedule-fill", "library_listen_later"],
  liked: ["ri-thumb-up-fill", "library_liked"],
  cached: ["ri-thunderstorms-fill", "hub_cached"],
};

const queueCollectionOp = (
  name: string,
  op: CollectionOp,
  tracks?: TrackItem[],
) => {
  if (!store.config.dbsync || name === CACHED_COLLECTION) return;
  void import("@modules/cloudSync").then((m) =>
    m.recordCollectionOp(name, op, tracks),
  );
};

const queueListOp = (key: ListKey, op: ListOp) => {
  if (!store.config.dbsync) return;
  void import("@modules/cloudSync").then((m) => m.recordListOp(key, op));
};

export const syncLibrary = (
  action: "tracks" | "schedule" | "init" | "boot",
  tracks?: TrackItem[],
) => {
  if (!store.config.dbsync) return;
  void import("@modules/cloudSync").then((m) => {
    if (action === "tracks" && tracks?.length) m.recordTrackUpdates(tracks);
    else if (action === "schedule") m.scheduleSync();
    else if (action === "boot") m.maybeBootSync();
    else if (action === "init")
      void m.runSync(store.config.dbsync!, { force: true });
  });
};

// New Library V2 utils

export const getMeta = (): Meta => {
  const meta = lsGetJSON<Meta | null>("library_meta", null);
  if (meta) {
    return meta;
  }

  const newMeta: Meta = { version: 5, tracks: 0 };

  const collections = getCollectionsKeys();
  for (const key of collections) {
    newMeta[key] = 0;
  }

  if (getLists("channels").length > 0) {
    newMeta.channels = 0;
  }

  if (getLists("playlists").length > 0) {
    newMeta.playlists = 0;
  }

  if (getLibraryAlbums().length > 0) {
    newMeta.albums = 0;
  }

  return newMeta;
};

/**
 * User-managed collection keys, reserved ones first. The `cached` and `discovery`
 * pseudo-collections are deliberately excluded: they render from their own
 * entries rather than from this list.
 */
export const getCollectionsKeys = () => {
  const allKeys = lsKeys("library_")
    .map((key) => key.slice(8))
    .filter(
      (key) =>
        !NON_COLLECTION_KEYS.includes(key) && !PSEUDO_COLLECTIONS.includes(key),
    );

  const meta = lsGetJSON<Record<string, number>>("library_meta", {});

  return [
    ...RESERVED_ORDER.filter((key) => allKeys.includes(key)),
    ...allKeys
      .filter((key) => !RESERVED_ORDER.includes(key))
      .sort((a, b) => (meta[a] || 0) - (meta[b] || 0)),
  ];
};

export const getTracksMap = (): Collection => getAllTracks();

export const getCollection = (name: string) =>
  lsGetJSON<string[]>("library_" + name, []);

export const getLists = <T extends "channels" | "playlists">(
  type: T,
): T extends "channels" ? Channel[] : Playlist[] =>
  lsGetJSON<T extends "channels" ? Channel[] : Playlist[]>(
    "library_" + type,
    [] as any,
  );

export const getLibraryAlbums = (): LibraryAlbums =>
  lsGetJSON<LibraryAlbums>("library_albums", []);

function toCollectionItems(
  ids: string[],
  tracks: Collection,
  collection: string,
): YTItem[] {
  return ids.flatMap((id) => {
    const track = tracks[id];
    return track
      ? [
          {
            ...track,
            type: "video" as const,
            context: { src: "collection" as const, id: collection },
          },
        ]
      : [];
  });
}

export function getCollectionItems(collectionId: string): YTItem[] {
  if (collectionId === CACHED_COLLECTION) {
    if (store.config.cachingMode === "off") return [];
    return toCollectionItems(
      getCachedTrackIdsSync(),
      getTracksMap(),
      CACHED_COLLECTION,
    );
  }

  return toCollectionItems(
    getCollection(collectionId),
    getTracksMap(),
    collectionId,
  );
}

/**
 * Track ids held by any collection other than `exclude`, including the
 * OPFS-backed cached collection. Used for reference counting before pruning.
 */
export const getReferencedTrackIds = (exclude?: string) => {
  const referenced = new Set<string>();
  for (const key of getCollectionsKeys()) {
    if (key === exclude) continue;
    getCollection(key).forEach((id) => referenced.add(id));
  }
  getCachedTrackIdsSync().forEach((id) => referenced.add(id));
  return referenced;
};

/** Drops library metadata for the given tracks once nothing references them. */
const pruneOrphanTracks = (ids: string[]) => {
  const referenced = getReferencedTrackIds();
  const toDelete: string[] = [];

  for (const id of ids) {
    if (referenced.has(id)) continue;
    if (getTrack(id)) toDelete.push(id);
  }

  if (toDelete.length > 0) void deleteTracks(toDelete);
};

export function saveTracksMap(tracks: Collection) {
  void replaceAllTracks(tracks);
}

export function saveCollection(name: string, collection: string[]) {
  lsSetJSON("library_" + name, collection);
}

/** Seeds the built-in collections on a fresh install. */
export function seedReservedCollections() {
  if (
    lsGetJSON("library_favorites", null) !== null &&
    lsGetJSON("library_history", null) !== null
  )
    return;

  for (const name of RESERVED_ORDER) {
    if (lsGetJSON(`library_${name}`, null) === null) saveCollection(name, []);
  }
}

export function saveLists<T extends "channels" | "playlists">(
  type: T,
  data: T extends "channels" ? Channel[] : Playlist[],
) {
  lsSetJSON(`library_${type}`, data);
  metaUpdater(type);
  queueListOp(type, { replace: data });
  rehydrateStores();
}

function saveLibraryAlbums(albums: LibraryAlbums) {
  lsSetJSON("library_albums", albums);
}

export function saveAlbumToLibrary(albumId: string, albumData: Album) {
  const albums = getLibraryAlbums();
  if (!albums.find((a) => a.id === albumId)) {
    albums.push(albumData);
    saveLibraryAlbums(albums);
    queueListOp("albums", { upsert: [albumData] });
  }
  metaUpdater("albums");
  rehydrateStores();
}

export function removeAlbumFromLibrary(albumId: string) {
  const albums = getLibraryAlbums();
  const newAlbums = albums.filter((a) => a.id !== albumId);
  saveLibraryAlbums(newAlbums);
  queueListOp("albums", { removeIds: [albumId] });
  metaUpdater("albums");
  rehydrateStores();
}

export function recordTrackPlay(track: TrackItem) {
  if (!track?.id) return;
  const now = Date.now();
  const existing = getTrack(track.id);

  const entry: TrackItem = existing
    ? {
        ...existing,
        playCount: (existing.playCount || 0) + 1,
        lastPlayed: now,
      }
    : {
        id: track.id,
        title: track.title,
        duration: track.duration,
        author: track.author,
        authorId: track.authorId || "",
        modified: now,
        playCount: 1,
        lastPlayed: now,
      };
  if (track.img && !entry.img) entry.img = track.img;
  if (track.albumId && !entry.albumId) entry.albumId = track.albumId;
  if (track.albumTitle && !entry.albumTitle)
    entry.albumTitle = track.albumTitle;
  void putTrack(entry);

  setStore((s) => {
    s.libraryUpdated = (s.libraryUpdated || 0) + 1;
  });
}

export function cacheTrackOnFinished(track: TrackItem) {
  if (!track?.id || track.id.startsWith("nd:")) return;
  if (store.config.cachingMode === "auto") {
    syncAudioCache([track.id], isTopicAuthor(track.author));
  }
}

/**
 * Writes audio for the given tracks into the OPFS cache, then trims the cache
 * back within the configured limit. With no ids it only enforces the limit.
 */
async function syncAudioCache(ids: string[], music?: boolean) {
  if (store.config.cachingMode === "off") return;

  const evicted = ids.length
    ? await cacheTracks(ids, music)
    : await enforceCacheLimit();

  if (evicted.length) pruneOrphanTracks(evicted);
  if (store.list.id === CACHED_COLLECTION) rehydrateStores();
}

/**
 * Switches the caching mode. Turning caching off drops the OPFS contents and
 * the cached collection, and the Cached view is closed if it is open.
 */
export function setCachingMode(mode: CachingMode) {
  if (mode === store.config.cachingMode) return;

  setConfig("cachingMode", mode);

  if (mode === "off") {
    const ids = getCollection(CACHED_COLLECTION);
    lsRemove("library_cached");
    clearOpusCache();
    pruneOrphanTracks(ids);
  } else syncAudioCache([]);

  if (store.list.id === CACHED_COLLECTION) {
    resetList();
    updateParam("collection");
  }

  setStore((s) => {
    s.libraryUpdated = (s.libraryUpdated || 0) + 1;
  });
  if (store.nav.active === "library")
    setStore((s) => {
      s.nav.active = "library";
    });
}

/** Cache limit removed - no-op for backward compatibility */
export function setCacheLimit(_megabytes: number) {
  // Cache limiting has been removed
}

export function addToCollection(name: string, data: TrackItem[]) {
  // Nothing to add means nothing to create; avoid empty collection entries.
  if (!data.some((item) => item?.id)) return;

  const collection = getCollection(name);
  const prepend = ["history", "favorites", "liked"].includes(name);
  const deviceLocal = name === CACHED_COLLECTION;
  const now = Date.now();
  const addedIds: string[] = [];
  const toSave: TrackItem[] = [];
  const tracksForSync: TrackItem[] = [];

  for (const item of data) {
    if (!item?.id) continue;
    const { id } = item;
    const idx = collection.indexOf(id);

    if (idx !== -1) collection.splice(idx, 1);

    if (prepend) collection.unshift(id);
    else collection.push(id);

    addedIds.push(id);

    const existing = getTrack(id);
    if (!existing) {
      const saved: TrackItem = { ...item, modified: item.modified || now };
      toSave.push(saved);
      if (!deviceLocal) tracksForSync.push(saved);
    } else if (!existing.modified) {
      const saved: TrackItem = { ...existing, modified: now };
      toSave.push(saved);
      if (!deviceLocal) tracksForSync.push(saved);
    } else if (!deviceLocal) {
      tracksForSync.push(existing);
    }
  }

  if (name === "history" && collection.length > MAX_HISTORY_SIZE) {
    collection.length = MAX_HISTORY_SIZE;
  }

  saveCollection(name, collection);
  if (toSave.length > 0) void putTracks(toSave);
  metaUpdater(name);

  if (!deviceLocal && addedIds.length > 0) {
    queueCollectionOp(
      name,
      { kind: "patch", upsert: addedIds, prepend },
      tracksForSync,
    );
  }

  if (deviceLocal) syncAudioCache(addedIds);

  if (store.list.id === name) rehydrateStores();
}

export function removeFromCollection(name: string, ids: string[]) {
  const collection = getCollection(name);
  const deviceLocal = name === CACHED_COLLECTION;
  const removed = ids.filter((id) => collection.includes(id));

  // Removing from a collection that does not hold any of the ids (including a
  // nonexistent collection) must not write a new empty collection entry.
  if (removed.length === 0) return;

  for (const id of removed) {
    const idx = collection.indexOf(id);
    if (idx !== -1) collection.splice(idx, 1);
  }

  saveCollection(name, collection);

  // Counted after the write so the collection no longer vouches for its own ids.
  const references = getReferencedTrackIds(name);
  const toDelete: string[] = [];

  for (const id of removed) {
    if (references.has(id)) continue;
    toDelete.push(id);
  }

  if (toDelete.length > 0) void deleteTracks(toDelete);
  metaUpdater(name);

  if (!deviceLocal) {
    queueCollectionOp(name, { kind: "patch", remove: removed });
  }

  if (deviceLocal) removed.forEach((id) => deleteCachedOpus(id));

  if (store.list.id === name) rehydrateStores();
}

export function deleteCollection(name: string) {
  const ids = getCollection(name);
  const deviceLocal = name === CACHED_COLLECTION;

  lsRemove("library_" + name);
  if (deviceLocal) clearOpusCache();

  const references = getReferencedTrackIds(name);
  const toDelete: string[] = [];

  for (const id of ids) {
    if (references.has(id)) continue;
    toDelete.push(id);
  }

  if (toDelete.length > 0) void deleteTracks(toDelete);

  if (!deviceLocal) {
    queueCollectionOp(name, { kind: "delete" });
    metaUpdater(name, true);
  }

  rehydrateStores();
}

export const metaUpdater = (key: string, remove?: boolean) => {
  // The cached collection is device-local, so it is neither synced nor tracked.
  if (key === CACHED_COLLECTION) return;

  const meta = getMeta();
  const timestamp = Date.now();

  if (remove) delete meta[key];
  else meta[key] = timestamp;

  lsSetJSON("library_meta", meta);
  if (store.config.dbsync) {
    setStore((s) => {
      s.syncState = "dirty";
    });
  }
};

export function recordCollectionReplace(name: string, ids: string[]) {
  saveCollection(name, ids);
  metaUpdater(name);
  queueCollectionOp(name, { kind: "replace", ids });
}

export function createCollection(title: string) {
  const taken =
    getCollectionsKeys().includes(title) || title in RESERVED_COLLECTIONS;
  if (taken) {
    setStore((s) => {
      s.snackbar = t("list_already_exists");
    });
    return;
  }

  saveCollection(title, []);
  metaUpdater(title);
  queueCollectionOp(title, { kind: "replace", ids: [] });
  rehydrateStores();
}

export function renameCollection(oldName: string, newName: string) {
  if (oldName === newName) return;

  const collections = getCollectionsKeys();
  if (collections.includes(newName) || newName in RESERVED_COLLECTIONS) {
    setStore((s) => {
      s.snackbar = t("list_already_exists");
    });
    return;
  }

  const collectionItems = getCollection(oldName);
  saveCollection(newName, collectionItems);
  lsRemove("library_" + oldName);
  metaUpdater(oldName, true);
  metaUpdater(newName);
  if (store.config.dbsync) {
    void import("@modules/cloudSync").then((m) =>
      m.recordCollectionRename(oldName, newName, collectionItems),
    );
  }
  rehydrateStores();
}

export function rehydrateStores() {
  if (
    store.nav.active === "list" &&
    store.list.type === "collection" &&
    store.list.id
  ) {
    fetchCollection(store.list.id);
  }

  if (store.nav.active === "library") {
    setStore((s) => {
      s.nav.active = "library";
    });
  }
}

export async function fetchCollection(
  id: string | null,
  shared: boolean = false,
  sortOverride?: { sortBy?: SortBy; sortOrder?: "asc" | "desc" },
  fromPopstate?: boolean,
) {
  if (!id) return;

  if (id === CACHED_COLLECTION && store.config.cachingMode === "off") {
    resetList();
    openSubView("library");
    return;
  }

  if (!fromPopstate) openSubView("list");

  setStore((s) => {
    s.list.isLoading = true;
  });

  const display =
    id === CACHED_COLLECTION
      ? t("hub_cached")
      : shared
        ? "Shared Collection"
        : id;
  const { reservedCollections } = store.list;
  const isReserved = reservedCollections.includes(id);

  setStore((s) => {
    s.list.name = decodeURIComponent(display);
    s.list.id = id;
    s.list.type = "collection";
    s.list.isReversed = isReserved;
    s.list.isShared = shared;
  });

  if (shared) {
    await getSharedCollection(id);
    updateParam("si", id);
  } else {
    getLocalCollection(id, sortOverride);
    updateParam("collection", id);
  }

  setStore((s) => {
    s.list.isLoading = false;
  });

  document.title = display + " - ytify";
}

function setObserver(callback: () => number) {
  const ref = document.querySelector(
    `.listContainer > :last-child`,
  ) as HTMLElement;
  if (!ref) return;
  const obs = new IntersectionObserver((entries, observer) =>
    entries.forEach((e) => {
      if (e.isIntersecting) {
        observer.disconnect();
        const itemsLeft = callback();
        if (itemsLeft) setObserver(callback);
      }
    }),
  );
  obs.observe(ref);
  setStore((s) => {
    s.list.observer = obs;
  });
}

function getLocalCollection(
  collection: string,
  sortOverride?: { sortBy?: SortBy; sortOrder?: "asc" | "desc" },
) {
  const isCached = collection === CACHED_COLLECTION;

  if (isCached) {
    const rawItems = getCollectionItems(collection);
    const items: YTItem[] = rawItems.map((item) => ({
      ...item,
      type: (item.type || "video") as "video" | "song",
    }));
    const displayName = t("hub_cached");
    // Both are local and already ordered, so neither is shared nor re-sorted.
    const flags = {
      type: "collection" as const,
      isShared: false,
      isReversed: true,
    };

    if (items.length === 0) {
      setStore((s) => {
        s.snackbar = "No items found";
      });
      setStore((s) => {
        Object.assign(s, flags);
        s.list.list = [];
        s.list.length = 0;
        s.list.name = displayName;
        s.list.id = collection;
      });
      return;
    }

    setStore((s) => {
      Object.assign(s, flags);
      s.list.name = displayName;
      s.list.id = collection;
      s.list.length = items.length;
      s.list.list = items;
    });
    return;
  }

  let ids = getCollection(decodeURI(collection));
  if (ids.length === 0) {
    setStore((s) => {
      s.snackbar = "No items found";
    });
    setStore((s) => {
      s.list.list = [];
      s.list.length = 0;
      s.list.name = collection;
    });
    return;
  }

  const tracks = getTracksMap();

  let sortedIds = ids;
  const isReserved = store.list.reservedCollections.includes(
    decodeURI(collection),
  );
  const sortBy = sortOverride?.sortBy ?? store.config.sortBy;
  const sortOrder = sortOverride?.sortOrder ?? store.config.sortOrder;
  if (!isReserved && (sortBy !== "modified" || sortOrder === "asc")) {
    const items = ids.map((id) => tracks[id]);
    const sortedItems = sortCollection(items, sortBy, sortOrder);
    sortedIds = sortedItems.map((item) => item.id);
  }

  const usePagination = sortedIds.length > 10;

  setStore((s) => {
    s.list.name = collection;
    s.list.length = sortedIds.length;
  });

  if (usePagination) {
    let loadedCount = 20;
    setStore((s) => {
      s.list.list = toCollectionItems(
        sortedIds.slice(0, loadedCount),
        tracks,
        collection,
      );
    });

    const observerCallback = () => {
      if (loadedCount >= sortedIds.length) return 0;
      const nextBatch = sortedIds.slice(loadedCount, loadedCount + 20);
      loadedCount += 20;

      setStore((s) => {
        s.list.list.push(...toCollectionItems(nextBatch, tracks, collection));
      });
      return sortedIds.length - loadedCount;
    };

    setTimeout(() => setObserver(observerCallback), 100);
  } else {
    setStore((s) => {
      s.list.list = toCollectionItems(sortedIds, tracks, collection);
    });
  }

  setStore((s) => {
    s.list.id = decodeURI(collection);
  });
}

async function getSharedCollection(id: string) {
  setStore((s) => {
    s.list.isLoading = true;
  });
  const data = await fetch(`${location.origin}/ss/${id}`)
    .then((res) => res.json())
    .catch(() => "");

  if (data) {
    if (Array.isArray(data)) {
      setStore((s) => {
        s.list.list = data;
      });
    } else if (typeof data === "object" && data.tracks) {
      setStore((s) => {
        s.list.name = data.collection || "Shared Collection";
        s.list.list = data.tracks;
      });
    }
  } else
    setStore((s) => {
      s.snackbar = `Collection does not exist`;
    });

  setStore((s) => {
    s.list.isLoading = false;
  });
}

export function cleanseLibraryData() {
  // Purge deprecated frequently played data
  lsRemove("library_frequently_played");
  const storedDrawer = lsGetJSON<any>("drawer", {});
  if (storedDrawer.libraryPlays) {
    delete storedDrawer.libraryPlays;
    lsSetJSON("drawer", storedDrawer);
  }

  // Never prune collections or tracks before IndexedDB finishes hydrating.
  if (!isTrackStoreInitialized()) return;

  // 1. Get all tracks from trackStore
  const rawTracks = getTracksMap();

  // 2. Identify all valid track IDs by checking all collections and cached tracks
  const collections = getCollectionsKeys();
  const referencedTrackIds = getReferencedTrackIds();

  // 3. Cleanse tracks incrementally while preserving canonical song fields.
  const toUpdate: TrackItem[] = [];
  const toDelete: string[] = [];

  for (const id in rawTracks) {
    if (!id || !referencedTrackIds.has(id)) {
      if (id) toDelete.push(id);
      continue;
    }

    const track = rawTracks[id];
    const cleanedTrack: TrackItem = {
      id: track.id,
      title: track.title,
      duration: track.duration,
      author: track.author,
      authorId: track.authorId || "",
      modified: track.modified || Date.now(),
    };
    if (track.img) cleanedTrack.img = track.img;
    if (track.albumId) cleanedTrack.albumId = track.albumId;
    if (track.albumTitle) cleanedTrack.albumTitle = track.albumTitle;
    if (typeof track.playCount === "number" && track.playCount > 0) {
      cleanedTrack.playCount = track.playCount;
    }
    if (typeof track.lastPlayed === "number" && track.lastPlayed > 0) {
      cleanedTrack.lastPlayed = track.lastPlayed;
    }

    if (Object.keys(track).length !== Object.keys(cleanedTrack).length) {
      toUpdate.push(cleanedTrack);
    }
  }

  if (toUpdate.length > 0) void putTracks(toUpdate);
  if (toDelete.length > 0) void deleteTracks(toDelete);

  // 4. Cleanse all other collections from empty or missing IDs
  for (const key of [...collections, CACHED_COLLECTION]) {
    const collection = lsGetJSON<string[]>("library_" + key, []);
    const validCollection = collection.filter((id) => id && rawTracks[id]);
    if (validCollection.length < collection.length) {
      console.log(
        `Found and removed ${collection.length - validCollection.length} invalid entries from '${key}' collection.`,
      );
      saveCollection(key, validCollection);
      if (key !== CACHED_COLLECTION) {
        queueCollectionOp(key, { kind: "replace", ids: validCollection });
      }
    }
  }
}
