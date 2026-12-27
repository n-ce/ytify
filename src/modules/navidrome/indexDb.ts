import { openDB, type IDBPDatabase } from "idb";
import { normalizeText } from "@utils";
import {
  fetchAlbumList,
  fetchArtists,
  fetchSearch3,
  getCodecLabel,
  isHiResAudio,
  normalizeCodec,
} from "./client";
import { loadNavidromeConfig, saveNavidromeConfig } from "./config";
import {
  PRIMARY_CODECS,
  type CodecFacet,
  type IndexedNavidromeAlbum,
  type IndexedNavidromeArtist,
  type IndexedNavidromeTrack,
  type IndexProgress,
  type NavidromeAlbumSort,
  type NavidromeArtistSort,
  type NavidromeAudioSort,
} from "./types";

const DB_NAME = "idb_navidrome";
const DB_VERSION = 1;
const TRACKS_STORE = "tracks";
const ALBUMS_STORE = "albums";
const ARTISTS_STORE = "artists";
const META_STORE = "meta";

let dbPromise: Promise<IDBPDatabase | null> | null = null;

export interface NavidromeIndexSnapshot {
  tracks: IndexedNavidromeTrack[];
  albums: IndexedNavidromeAlbum[];
  artists: IndexedNavidromeArtist[];
  lastIndexedAt: number;
}

let memorySnapshot: NavidromeIndexSnapshot | null = null;

function openIndexDB(): Promise<IDBPDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(TRACKS_STORE)) {
          db.createObjectStore(TRACKS_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(ALBUMS_STORE)) {
          db.createObjectStore(ALBUMS_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(ARTISTS_STORE)) {
          db.createObjectStore(ARTISTS_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE);
        }
      },
    }).catch(() => {
      dbPromise = null;
      return null;
    });
  }
  return dbPromise;
}

export async function loadNavidromeIndex(): Promise<NavidromeIndexSnapshot> {
  if (memorySnapshot) return memorySnapshot;
  const db = await openIndexDB();
  if (!db) {
    return { tracks: [], albums: [], artists: [], lastIndexedAt: 0 };
  }
  const [tracks, albums, artists, lastIndexedAt] = await Promise.all([
    db.getAll(TRACKS_STORE) as Promise<IndexedNavidromeTrack[]>,
    db.getAll(ALBUMS_STORE) as Promise<IndexedNavidromeAlbum[]>,
    db.getAll(ARTISTS_STORE) as Promise<IndexedNavidromeArtist[]>,
    db.get(META_STORE, "lastIndexedAt") as Promise<number | undefined>,
  ]);
  memorySnapshot = {
    tracks,
    albums,
    artists,
    lastIndexedAt: lastIndexedAt || 0,
  };
  return memorySnapshot;
}

export function getCachedIndexSnapshot(): NavidromeIndexSnapshot | null {
  return memorySnapshot;
}

export async function syncNavidromeIndex(
  onProgress?: (p: IndexProgress) => void,
  signal?: AbortSignal,
): Promise<NavidromeIndexSnapshot> {
  const tracks: IndexedNavidromeTrack[] = [];
  const albumCodecs = new Map<string, Set<string>>();
  const albumHiRes = new Set<string>();
  const artistCodecs = new Map<string, Set<string>>();
  const artistHiRes = new Set<string>();

  // 1. Page through all audio tracks via search3
  const songPageSize = 500;
  let songOffset = 0;
  while (true) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const page = await fetchSearch3(
      "",
      { songCount: songPageSize, songOffset },
      signal,
    );
    if (!page.songs.length) break;

    for (const s of page.songs) {
      const codec = normalizeCodec(s.suffix, s.contentType);
      const hiRes = isHiResAudio(s.bitDepth, s.samplingRate);
      tracks.push({
        id: s.id,
        title: s.title || "Untitled",
        artist: s.artist || "",
        artistId: s.artistId || "",
        album: s.album || "",
        albumId: s.albumId || "",
        coverArt: s.coverArt || s.albumId || "",
        duration: s.duration || 0,
        codec,
        suffix: s.suffix || "",
        contentType: s.contentType || "",
        bitRate: s.bitRate || 0,
        bitDepth: s.bitDepth || 0,
        samplingRate: s.samplingRate || 0,
        size: s.size || 0,
        year: s.year || 0,
        genre: s.genre || "",
        track: s.track || 0,
        discNumber: s.discNumber || 0,
        playCount: s.playCount || 0,
        starred: Boolean(s.starred),
        createdAt: s.created ? Date.parse(s.created) || 0 : 0,
        isHiRes: hiRes,
      });

      if (s.albumId) {
        let set = albumCodecs.get(s.albumId);
        if (!set) {
          set = new Set();
          albumCodecs.set(s.albumId, set);
        }
        set.add(codec);
        if (hiRes) albumHiRes.add(s.albumId);
      }
      if (s.artistId) {
        let set = artistCodecs.get(s.artistId);
        if (!set) {
          set = new Set();
          artistCodecs.set(s.artistId, set);
        }
        set.add(codec);
        if (hiRes) artistHiRes.add(s.artistId);
      }
    }

    onProgress?.({
      phase: "tracks",
      tracks: tracks.length,
      albums: 0,
      artists: 0,
    });

    if (page.songs.length < songPageSize) break;
    songOffset += page.songs.length;
  }

  // 2. Page through all albums via getAlbumList2
  const albums: IndexedNavidromeAlbum[] = [];
  const albumPageSize = 500;
  let albumOffset = 0;
  while (true) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const page = await fetchAlbumList(
      "alphabeticalByName",
      albumPageSize,
      albumOffset,
    );
    if (!page.length) break;

    for (const a of page) {
      albums.push({
        id: a.id,
        name: a.name || "Untitled Album",
        artist: a.artist || "",
        artistId: a.artistId || "",
        coverArt: a.coverArt || a.id,
        songCount: a.songCount || 0,
        duration: a.duration || 0,
        year: a.year || 0,
        genre: a.genre || "",
        playCount: a.playCount || 0,
        starred: Boolean(a.starred),
        createdAt: a.created ? Date.parse(a.created) || 0 : 0,
        playedAt: a.played ? Date.parse(a.played) || 0 : 0,
        codecs: Array.from(albumCodecs.get(a.id) || []),
        hasHiRes: albumHiRes.has(a.id),
      });
    }

    onProgress?.({
      phase: "albums",
      tracks: tracks.length,
      albums: albums.length,
      artists: 0,
    });

    if (page.length < albumPageSize) break;
    albumOffset += page.length;
  }

  // 3. Fetch all artists
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const rawArtists = await fetchArtists();
  const artists: IndexedNavidromeArtist[] = rawArtists.map((ar) => ({
    id: ar.id,
    name: ar.name,
    coverArt: ar.coverArt || ar.id,
    albumCount: ar.albumCount || 0,
    starred: Boolean(ar.starred),
    codecs: Array.from(artistCodecs.get(ar.id) || []),
    hasHiRes: artistHiRes.has(ar.id),
  }));

  onProgress?.({
    phase: "meta",
    tracks: tracks.length,
    albums: albums.length,
    artists: artists.length,
  });

  const lastIndexedAt = Date.now();
  const db = await openIndexDB();
  if (db) {
    const tx = db.transaction(
      [TRACKS_STORE, ALBUMS_STORE, ARTISTS_STORE, META_STORE],
      "readwrite",
    );
    const tracksStore = tx.objectStore(TRACKS_STORE);
    const albumsStore = tx.objectStore(ALBUMS_STORE);
    const artistsStore = tx.objectStore(ARTISTS_STORE);
    const metaStore = tx.objectStore(META_STORE);

    void tracksStore.clear();
    void albumsStore.clear();
    void artistsStore.clear();
    for (const tr of tracks) void tracksStore.put(tr);
    for (const al of albums) void albumsStore.put(al);
    for (const ar of artists) void artistsStore.put(ar);
    void metaStore.put(lastIndexedAt, "lastIndexedAt");
    await tx.done;
  }

  memorySnapshot = { tracks, albums, artists, lastIndexedAt };

  const cfg = loadNavidromeConfig();
  saveNavidromeConfig({ ...cfg, lastIndexedAt });

  onProgress?.({
    phase: "done",
    tracks: tracks.length,
    albums: albums.length,
    artists: artists.length,
  });

  return memorySnapshot;
}

export async function clearNavidromeIndex(): Promise<void> {
  memorySnapshot = null;
  const db = await openIndexDB();
  if (!db) return;
  const tx = db.transaction(
    [TRACKS_STORE, ALBUMS_STORE, ARTISTS_STORE, META_STORE],
    "readwrite",
  );
  await Promise.all([
    tx.objectStore(TRACKS_STORE).clear(),
    tx.objectStore(ALBUMS_STORE).clear(),
    tx.objectStore(ARTISTS_STORE).clear(),
    tx.objectStore(META_STORE).clear(),
  ]);
  await tx.done;
}

/* Pure facet/filter/sort helpers (unit-testable without IndexedDB) */

export function computeCodecFacets(counts: Map<string, number>): CodecFacet[] {
  const seen = new Set<string>();
  const primary: CodecFacet[] = [];
  for (const key of PRIMARY_CODECS) {
    seen.add(key);
    primary.push({
      key,
      label: getCodecLabel(key),
      count: counts.get(key) || 0,
    });
  }

  const extras: CodecFacet[] = [];
  for (const [key, count] of counts.entries()) {
    if (seen.has(key) || count <= 0) continue;
    extras.push({ key, label: getCodecLabel(key), count });
  }
  extras.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return [...primary, ...extras];
}

export function countTrackCodecs(tracks: IndexedNavidromeTrack[]): {
  counts: Map<string, number>;
  hiResCount: number;
} {
  const counts = new Map<string, number>();
  let hiResCount = 0;
  for (const t of tracks) {
    counts.set(t.codec, (counts.get(t.codec) || 0) + 1);
    if (t.isHiRes) hiResCount++;
  }
  return { counts, hiResCount };
}

export function countAlbumCodecs(albums: IndexedNavidromeAlbum[]): {
  counts: Map<string, number>;
  hiResCount: number;
} {
  const counts = new Map<string, number>();
  let hiResCount = 0;
  for (const a of albums) {
    for (const c of a.codecs) {
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    if (a.hasHiRes) hiResCount++;
  }
  return { counts, hiResCount };
}

export function filterAndSortTracks(
  tracks: IndexedNavidromeTrack[],
  opts: {
    query: string;
    codec: string; // "all" | "hires" | normalized codec
    sort: NavidromeAudioSort;
    order: "asc" | "desc";
  },
): IndexedNavidromeTrack[] {
  const q = normalizeText(opts.query.trim());
  const filtered = tracks.filter((t) => {
    if (opts.codec === "hires" && !t.isHiRes) return false;
    if (
      opts.codec !== "all" &&
      opts.codec !== "hires" &&
      t.codec !== opts.codec
    )
      return false;
    if (q) {
      return (
        normalizeText(t.title).includes(q) ||
        normalizeText(t.artist).includes(q) ||
        normalizeText(t.album).includes(q) ||
        normalizeText(t.genre).includes(q)
      );
    }
    return true;
  });

  const dir = opts.order === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    switch (opts.sort) {
      case "recent":
        cmp = a.createdAt - b.createdAt;
        break;
      case "frequent":
        cmp = a.playCount - b.playCount;
        break;
      case "duration":
        cmp = a.duration - b.duration;
        break;
      case "bitrate":
        cmp = a.bitRate - b.bitRate;
        break;
      case "year":
        cmp = a.year - b.year;
        break;
      case "artist":
        cmp =
          a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
        break;
      case "album":
        cmp =
          a.album.localeCompare(b.album) ||
          a.discNumber - b.discNumber ||
          a.track - b.track;
        break;
      case "name":
      default:
        cmp = a.title.localeCompare(b.title);
        break;
    }
    return cmp * dir;
  });

  return filtered;
}

export function filterAndSortAlbums(
  albums: IndexedNavidromeAlbum[],
  opts: {
    query: string;
    codec: string;
    sort: NavidromeAlbumSort;
    order: "asc" | "desc";
    randomSeed?: number;
  },
): IndexedNavidromeAlbum[] {
  const q = normalizeText(opts.query.trim());
  const filtered = albums.filter((a) => {
    if (opts.codec === "hires" && !a.hasHiRes) return false;
    if (
      opts.codec !== "all" &&
      opts.codec !== "hires" &&
      !a.codecs.includes(opts.codec)
    )
      return false;
    if (q) {
      return (
        normalizeText(a.name).includes(q) ||
        normalizeText(a.artist).includes(q) ||
        normalizeText(a.genre).includes(q)
      );
    }
    return true;
  });

  if (opts.sort === "random") {
    let seed = opts.randomSeed || 1;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let i = filtered.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [filtered[i], filtered[j]] = [filtered[j], filtered[i]];
    }
    return filtered;
  }

  const dir = opts.order === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    switch (opts.sort) {
      case "recent":
        cmp = a.createdAt - b.createdAt;
        break;
      case "played":
        cmp = a.playedAt - b.playedAt;
        break;
      case "frequent":
        cmp = a.playCount - b.playCount;
        break;
      case "year":
        cmp = a.year - b.year;
        break;
      case "artist":
        cmp = a.artist.localeCompare(b.artist) || a.name.localeCompare(b.name);
        break;
      case "name":
      default:
        cmp = a.name.localeCompare(b.name);
        break;
    }
    return cmp * dir;
  });

  return filtered;
}

export function filterAndSortArtists(
  artists: IndexedNavidromeArtist[],
  opts: {
    query: string;
    codec: string;
    sort: NavidromeArtistSort;
    order: "asc" | "desc";
  },
): IndexedNavidromeArtist[] {
  const q = normalizeText(opts.query.trim());
  const filtered = artists.filter((a) => {
    if (opts.codec === "hires" && !a.hasHiRes) return false;
    if (
      opts.codec !== "all" &&
      opts.codec !== "hires" &&
      !a.codecs.includes(opts.codec)
    )
      return false;
    if (q) return normalizeText(a.name).includes(q);
    return true;
  });

  const dir = opts.order === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    const cmp =
      opts.sort === "albums"
        ? a.albumCount - b.albumCount || a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name);
    return cmp * dir;
  });

  return filtered;
}

export function indexedTrackToTrackItem(
  tr: IndexedNavidromeTrack,
  getImg: (coverArt: string) => string,
  formatBadge: (meta: TrackAudioMeta) => string,
  showBadge: boolean,
): YTItem {
  const audioMeta: TrackAudioMeta = {
    suffix: tr.suffix || tr.codec,
    bitRate: tr.bitRate,
    bitDepth: tr.bitDepth,
    samplingRate: tr.samplingRate,
    size: tr.size,
    contentType: tr.contentType,
    year: tr.year,
    genre: tr.genre,
    playCount: tr.playCount,
    starred: tr.starred,
    track: tr.track,
    discNumber: tr.discNumber,
  };
  const badge = showBadge ? formatBadge(audioMeta) : "";
  const subParts = [badge, tr.album].filter(Boolean);
  const hh = Math.floor(tr.duration / 3600);
  const mm = Math.floor((tr.duration % 3600) / 60);
  const ss = Math.floor(tr.duration % 60);
  const duration =
    (hh > 0 ? `${hh}:` : "") +
    `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;

  return {
    id: `nd:${tr.id}`,
    title: tr.title,
    author: tr.artist,
    authorId: tr.artistId ? `nd:artist:${tr.artistId}` : "",
    albumId: tr.albumId ? `nd:album:${tr.albumId}` : undefined,
    albumTitle: tr.album,
    duration,
    img: getImg(tr.coverArt),
    subtext: subParts.join(" • "),
    type: "song",
    audioMeta,
    context: { src: "navidrome", id: tr.album || "Navidrome" },
  };
}

export function updateTrackStarredInMemory(rawId: string, starred: boolean) {
  if (!memorySnapshot) return;
  const target = memorySnapshot.tracks.find((t) => t.id === rawId);
  if (target) target.starred = starred;
  void openIndexDB().then(async (db) => {
    if (!db) return;
    const item = (await db.get(TRACKS_STORE, rawId)) as
      IndexedNavidromeTrack | undefined;
    if (item) {
      item.starred = starred;
      await db.put(TRACKS_STORE, item);
    }
  });
}
