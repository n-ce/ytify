import {
  setStore,
  t,
  listStore,
  setListStore,
  navStore,
  setNavStore,
  updateParam,
  openSubView,
  resetList,
} from "@stores";
import {
  cachingMode,
  config,
  drawer,
  setCachingModeSignal,
  setConfig,
  type CachingMode,
} from "@config";
import {
  sortCollection,
  lsGetJSON,
  lsSetJSON,
  lsRemove,
  lsKeys,
  isTopicAuthor,
  isTrackMusic,
  hasCollapsedArtists,
} from "@utils";
import {
  cacheTracks,
  clearOpusCache,
  deleteCachedOpus,
  enforceCacheLimit,
  getCachedTrackIdsSync,
} from "@modules/audioCache";
import {
  getAllTracks,
  getTrack,
  putTrack,
  putTracks,
  deleteTracks,
  initTrackStore,
} from "@modules/trackStore";

/** The OPFS-backed "Cached" collection. Device-local: it never syncs. */
export const CACHED_COLLECTION = "cached";

/** The algorithmically ranked "Discovery" collection. Virtual: never stored. */
export const DISCOVERY_COLLECTION = "discovery";

/** Collections that are not user-managed localStorage collection lists. */
const PSEUDO_COLLECTIONS = [CACHED_COLLECTION, DISCOVERY_COLLECTION];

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
  discovery: ["ri-compass-3-fill", "hub_discovery"],
};

export const syncLibrary = (
  action: "add" | "remove" | "schedule" | "init",
  id?: string,
) => {
  if (config.dbsync)
    import("@modules/cloudSync").then((m) => {
      if (action === "add" && id) m.addDirtyTrack(id);
      else if (action === "remove" && id) m.removeDirtyTrack(id);
      else if (action === "schedule") m.scheduleSync();
      else if (action === "init") m.runSync(config.dbsync!);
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
export const getTrackById = (id: string): TrackItem | undefined => getTrack(id);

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
    if (!id) return [];
    const track = tracks[id];
    return track
      ? [
          {
            ...track,
            subtext: track.albumTitle || "",
            type: (track.artists?.length ? "song" : "video") as
              "song" | "video",
            context: { src: "collection" as const, id: collection },
          },
        ]
      : [
          {
            id,
            title: id,
            duration: "00:00",
            author: "Unknown",
            authorId: "",
            subtext: "",
            type: "video" as const,
            context: { src: "collection" as const, id: collection },
          },
        ];
  });
}

export function getCollectionItems(collectionId: string): YTItem[] {
  if (collectionId === CACHED_COLLECTION) {
    if (cachingMode() === "off") return [];
    return toCollectionItems(
      getCachedTrackIdsSync(),
      getTracksMap(),
      CACHED_COLLECTION,
    );
  }

  if (collectionId === DISCOVERY_COLLECTION) {
    return ((drawer.discovery || []) as (YTItem & { frequency: number })[]).map(
      (item) => ({
        ...item,
        type: (item.type || "video") as "video" | "song",
        context: { src: "collection" as const, id: DISCOVERY_COLLECTION },
      }),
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
const getReferencedTrackIds = (exclude?: string) => {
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
  const orphans = ids.filter((id) => !referenced.has(id));
  if (orphans.length > 0) {
    deleteTracks(orphans);
  }
};

export function saveTracksMap(tracks: Collection) {
  putTracks(Object.values(tracks));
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
  }
  metaUpdater("albums");
  rehydrateStores();
}

export function removeAlbumFromLibrary(albumId: string) {
  const albums = getLibraryAlbums();
  const newAlbums = albums.filter((a) => a.id !== albumId);
  saveLibraryAlbums(newAlbums);
  metaUpdater("albums");
  rehydrateStores();
}

export function recordTrackPlay(track: TrackItem) {
  if (!track?.id) return;
  const { id } = track;
  const existing = getTrack(id);

  if (!existing) {
    const isSong = Boolean(
      track.artists?.length || (track.author && isTopicAuthor(track.author)),
    );
    const cleanArtists: ArtistCredit[] | undefined = track.artists?.length
      ? track.artists
      : isSong && track.author
        ? [
            {
              name: track.author.replace(/\s*-\s*Topic$/i, "").trim(),
              id: track.authorId || undefined,
            },
          ]
        : undefined;

    const cleanedTrack: TrackItem = {
      id: track.id,
      title: track.title,
      duration: track.duration,
      img: track.img || undefined,
      albumId: track.albumId || undefined,
      albumTitle: track.albumTitle || undefined,
      modified: Date.now(),
      ...(cleanArtists
        ? { artists: cleanArtists }
        : {
            author: track.author || "",
            authorId: track.authorId || "",
          }),
    };
    putTrack(cleanedTrack);
  } else {
    let changed = false;
    if (!existing.albumId && track.albumId) {
      existing.albumId = track.albumId;
      changed = true;
    }
    if (track.albumTitle && !existing.albumTitle) {
      existing.albumTitle = track.albumTitle;
      changed = true;
    }
    if (track.img && !existing.img) {
      existing.img = track.img;
      changed = true;
    }
    if (
      track.artists?.length &&
      (!existing.artists?.length ||
        track.artists.length > existing.artists.length)
    ) {
      existing.artists = track.artists;
      delete existing.author;
      delete existing.authorId;
      changed = true;
    }
    if (changed) {
      existing.modified = Date.now();
      putTrack(existing);
    }
  }

  setStore("libraryUpdated", (c) => (c || 0) + 1);
}

export function cacheTrackOnFinished(track: TrackItem) {
  if (!track?.id) return;
  if (cachingMode() === "auto") {
    syncAudioCache([track.id], isTrackMusic(track));
  }
}

/**
 * Writes audio for the given tracks into the OPFS cache, then trims the cache
 * back within the configured limit. With no ids it only enforces the limit.
 */
async function syncAudioCache(ids: string[], music?: boolean) {
  if (cachingMode() === "off") return;

  const evicted = ids.length
    ? await cacheTracks(ids, music)
    : await enforceCacheLimit();

  if (evicted.length) pruneOrphanTracks(evicted);
  if (listStore.id === CACHED_COLLECTION) rehydrateStores();
}

/**
 * Switches the caching mode. Turning caching off drops the OPFS contents and
 * the cached collection, and the Cached view is closed if it is open.
 */
export function setCachingMode(mode: CachingMode) {
  if (mode === cachingMode()) return;

  setCachingModeSignal(mode);
  setConfig("cachingMode", mode);

  if (mode === "off") {
    const ids = getCollection(CACHED_COLLECTION);
    lsRemove("library_cached");
    clearOpusCache();
    pruneOrphanTracks(ids);
  } else syncAudioCache([]);

  if (listStore.id === CACHED_COLLECTION) {
    resetList();
    updateParam("collection");
  }

  setStore("libraryUpdated", (c) => (c || 0) + 1);
  if (navStore.active === "library") setNavStore("active", "library");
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
  const tracksToSave: TrackItem[] = [];

  for (const item of data) {
    if (!item?.id) continue;
    const { id } = item;
    const idx = collection.indexOf(id);

    if (idx !== -1) collection.splice(idx, 1);

    if (prepend) collection.unshift(id);
    else collection.push(id);

    const existing = getTrack(id);
    const artists =
      (item.artists?.length || 0) > (existing?.artists?.length || 0)
        ? item.artists
        : existing?.artists?.length
          ? existing.artists.some((a) => a.id) ||
            !item.artists?.some((a) => a.id)
            ? existing.artists
            : item.artists
          : item.artists;
    const isSong = Boolean(
      artists?.length || (item.author && isTopicAuthor(item.author)),
    );
    const cleanArtists: ArtistCredit[] | undefined = artists?.length
      ? artists
      : isSong && item.author
        ? [
            {
              name: (item.author || "").replace(/\s*-\s*Topic$/i, "").trim(),
              id: item.authorId || existing?.authorId || undefined,
            },
          ]
        : undefined;

    const trackItem: TrackItem = {
      id: item.id,
      title: item.title,
      duration: item.duration,
      img: item.img || existing?.img || undefined,
      albumId: item.albumId || existing?.albumId || undefined,
      albumTitle: item.albumTitle || existing?.albumTitle || undefined,
      modified: existing?.modified || item.modified || now,
      ...(cleanArtists
        ? { artists: cleanArtists }
        : {
            author: item.author || existing?.author || "",
            authorId: item.authorId || existing?.authorId || "",
          }),
    };

    tracksToSave.push(trackItem);

    if (!deviceLocal) syncLibrary("add", id);
  }

  saveCollection(name, collection);
  putTracks(tracksToSave);
  metaUpdater(name);

  // Background-enrich any tracks missing album metadata, cover art, or split artist credits
  const enrichIds = tracksToSave
    .filter(
      (t) =>
        t?.id &&
        (!t.albumId || !t.albumTitle || !t.img || hasCollapsedArtists(t)),
    )
    .map((t) => t.id);
  if (enrichIds.length > 0) {
    import("@modules/metadataFixer").then((m) => m.healTracks(enrichIds, name));
  }

  if (deviceLocal) syncAudioCache(data.map((item) => item?.id).filter(Boolean));

  if (listStore.id === name) rehydrateStores();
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
    if (!deviceLocal) syncLibrary("remove", id);
  }

  if (toDelete.length > 0) {
    deleteTracks(toDelete);
  }

  metaUpdater(name);

  if (deviceLocal) removed.forEach((id) => deleteCachedOpus(id));

  if (listStore.id === name) rehydrateStores();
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
    if (!deviceLocal) syncLibrary("remove", id);
  }

  if (toDelete.length > 0) {
    deleteTracks(toDelete);
  }

  if (!deviceLocal) {
    if (config.dbsync) {
      import("@modules/cloudSync").then((m) => m.markCollectionDeleted(name));
    }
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
  setStore("syncState", "dirty");
  syncLibrary("schedule");
};

export function createCollection(title: string) {
  const taken =
    getCollectionsKeys().includes(title) || title in RESERVED_COLLECTIONS;
  if (taken) {
    setStore("snackbar", t("list_already_exists"));
    return;
  }

  saveCollection(title, []);
  metaUpdater(title);
  rehydrateStores();
}

export function renameCollection(oldName: string, newName: string) {
  if (oldName === newName) return;

  const collections = getCollectionsKeys();
  if (collections.includes(newName) || newName in RESERVED_COLLECTIONS) {
    setStore("snackbar", t("list_already_exists"));
    return;
  }

  const collectionItems = getCollection(oldName);
  saveCollection(newName, collectionItems);
  lsRemove("library_" + oldName);
  metaUpdater(oldName, true);
  metaUpdater(newName);
  rehydrateStores();
}

export function rehydrateStores() {
  if (listStore.type === "collection" && listStore.id) {
    fetchCollection(listStore.id);
  }

  if (navStore.active === "library") {
    setNavStore("active", "library");
  }
}

export async function fetchCollection(
  id: string | null,
  shared: boolean = false,
) {
  if (!id) return;

  await initTrackStore();

  if (id === CACHED_COLLECTION && cachingMode() === "off") {
    resetList();
    openSubView("library");
    return;
  }

  openSubView("list");

  let resolvedId = id;
  if (!shared) {
    try {
      resolvedId = decodeURIComponent(id);
    } catch {}
  }

  const display =
    resolvedId === CACHED_COLLECTION
      ? t("hub_cached")
      : resolvedId === DISCOVERY_COLLECTION
        ? t("hub_discovery")
        : shared
          ? "Shared Collection"
          : resolvedId;
  const { reservedCollections } = listStore;
  const isReserved = reservedCollections.includes(resolvedId);

  setListStore({
    name: display,
    id: resolvedId,
    type: "collection",
    isReversed: isReserved,
    isShared: shared,
    isLoading: shared,
  });

  if (shared) {
    await getSharedCollection(resolvedId);
    updateParam("si", resolvedId);
  } else {
    getLocalCollection(resolvedId);
    updateParam("collection", resolvedId);
  }

  setListStore("isLoading", false);

  if (typeof document !== "undefined") {
    document.title = display + " - ytify";
  }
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
  setListStore("observer", obs);
}

function getLocalCollection(collection: string) {
  listStore.observer.disconnect();
  const isCached = collection === CACHED_COLLECTION;
  const isDiscovery = collection === DISCOVERY_COLLECTION;

  if (isCached || isDiscovery) {
    const rawItems = getCollectionItems(collection);
    const items: YTItem[] = rawItems.map((item) => ({
      ...item,
      type: (item.type || "video") as "video" | "song",
    }));
    const displayName = isCached ? t("hub_cached") : t("hub_discovery");
    // Both are local and already ordered, so neither is shared nor re-sorted.
    const flags = {
      type: "collection" as const,
      isShared: false,
      isReversed: true,
    };

    if (items.length === 0) {
      setStore("snackbar", "No items found");
      setListStore({
        ...flags,
        list: [],
        length: 0,
        name: displayName,
        id: collection,
      });
      return;
    }

    setListStore({
      ...flags,
      name: displayName,
      id: collection,
      length: items.length,
      list: items,
    });
    return;
  }

  let ids = getCollection(collection);
  if (ids.length === 0) {
    setStore("snackbar", "No items found");
    setListStore({ list: [], length: 0, name: collection });
    return;
  }

  const tracks = getTracksMap();

  // If any IDs are missing from local trackStore, missing album metadata, or collapsed multi-artist strings, background-heal them via songdata
  const missingOrIncompleteIds = ids.filter((id) => {
    const t = tracks[id];
    return (
      !t ||
      ((t.artists?.length || isTopicAuthor(t.author)) &&
        (!t.albumId || hasCollapsedArtists(t)))
    );
  });
  if (missingOrIncompleteIds.length > 0) {
    import("@modules/metadataFixer").then((m) =>
      m.healTracks(missingOrIncompleteIds, collection),
    );
  }

  let sortedIds = ids;
  const isReserved = listStore.reservedCollections.includes(collection);
  if (
    !isReserved &&
    (config.sortBy !== "modified" || config.sortOrder === "asc")
  ) {
    const items = ids.map(
      (id) =>
        tracks[id] ||
        ({ id, title: id, author: "", duration: "00:00" } as TrackItem),
    );
    const sortedItems = sortCollection(items, config.sortBy, config.sortOrder);
    sortedIds = sortedItems.map((item) => item.id);
  }

  const usePagination = sortedIds.length > 10;

  setListStore({
    name: collection,
    length: sortedIds.length,
  });

  if (usePagination) {
    let loadedCount = 20;
    setListStore(
      "list",
      toCollectionItems(sortedIds.slice(0, loadedCount), tracks, collection),
    );

    const observerCallback = () => {
      if (loadedCount >= sortedIds.length) return 0;
      const nextBatch = sortedIds.slice(loadedCount, loadedCount + 20);
      loadedCount += 20;

      setListStore("list", (l) => [
        ...l,
        ...toCollectionItems(nextBatch, tracks, collection),
      ]);
      return sortedIds.length - loadedCount;
    };

    setTimeout(() => setObserver(observerCallback), 100);
  } else {
    setListStore("list", toCollectionItems(sortedIds, tracks, collection));
  }

  setListStore("id", collection);
}

async function getSharedCollection(id: string) {
  setListStore("isLoading", true);
  const data = await fetch(`${location.origin}/ss/${id}`)
    .then((res) => res.json())
    .catch(() => "");

  if (data) {
    if (Array.isArray(data)) {
      setListStore("list", data);
    } else if (typeof data === "object" && data.tracks) {
      setListStore({
        name: data.collection || "Shared Collection",
        list: data.tracks,
      });
    }
  } else setStore("snackbar", `Collection does not exist`);

  setListStore("isLoading", false);
}

export async function cleanseLibraryData() {
  await initTrackStore();

  // Purge deprecated frequently played data
  lsRemove("library_frequently_played");
  lsRemove("library_tracks");
  const storedDrawer = lsGetJSON<any>("drawer", {});
  if (storedDrawer.libraryPlays) {
    delete storedDrawer.libraryPlays;
    lsSetJSON("drawer", storedDrawer);
  }

  // 1. Get all tracks from trackStore
  const rawTracks = getTracksMap();
  const rawCount = Object.keys(rawTracks).length;

  // 2. Identify all valid track IDs by checking all collections and cached tracks
  const collections = getCollectionsKeys();
  const referencedTrackIds = getReferencedTrackIds();

  // SAFETY: If there are referenced tracks in collections but rawTracks is empty,
  // do NOT wipe collections!
  if (rawCount === 0 && referencedTrackIds.size > 0) {
    console.warn(
      "[cleanseLibraryData] rawTracks is empty while collections have referenced tracks. Skipping prune.",
    );
    return;
  }

  // 3. Cleanse library_tracks: Only keep tracks that are referenced and preserve legitimate properties
  const cleanedTracks: TrackItem[] = [];
  const unreferencedIds: string[] = [];

  for (const id in rawTracks) {
    if (id && referencedTrackIds.has(id)) {
      const track = rawTracks[id];
      const isSong = Boolean(track.artists?.length);
      const cleanedTrack: TrackItem = {
        id: track.id,
        title: track.title,
        duration: track.duration,
        img: track.img || undefined,
        albumId: track.albumId || undefined,
        albumTitle: track.albumTitle || undefined,
        modified: track.modified || Date.now(),
        ...(isSong
          ? { artists: track.artists }
          : {
              author: track.author || "",
              authorId: track.authorId || "",
            }),
      };
      cleanedTracks.push(cleanedTrack);
    } else if (id) {
      unreferencedIds.push(id);
    }
  }

  if (unreferencedIds.length > 0) {
    deleteTracks(unreferencedIds);
  }
  if (cleanedTracks.length > 0) {
    putTracks(cleanedTracks);
  }

  // 4. Cleanse all other collections: remove only empty or falsy IDs (never wipe user collections)
  for (const key of [...collections, CACHED_COLLECTION]) {
    const collection = lsGetJSON<string[]>("library_" + key, []);
    const validCollection = collection.filter((id) =>
      Boolean(id && typeof id === "string" && id.trim()),
    );
    if (validCollection.length < collection.length) {
      console.log(
        `Found and removed ${collection.length - validCollection.length} invalid entries from '${key}' collection.`,
      );
      saveCollection(key, validCollection);
    }
  }
}
