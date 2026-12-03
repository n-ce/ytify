import { beforeEach, describe, expect, test } from "bun:test";
import {
  getTrack,
  getAllTracks,
  putTrack,
  putTracks,
  deleteTracks,
  clearTracks,
} from "../src/modules/trackStore.ts";
import {
  addToCollection,
  recordTrackPlay,
  cleanseLibraryData,
  fetchCollection,
  getCollection,
} from "../src/modules/library.ts";
import { healTracks } from "../src/modules/metadataFixer.ts";
import { listStore } from "../src/store.ts";
import { getSongData } from "../src/backend/getSongData.ts";

class MemoryStorage {
  private store = new Map<string, string>();

  get length() {
    return this.store.size;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

describe("trackStore & TrackItem legit properties", () => {
  beforeEach(async () => {
    (globalThis as any).localStorage = new MemoryStorage();
    await clearTracks();
  });

  test("stores, retrieves, and persists albumId, albumTitle, and img", async () => {
    const track: TrackItem = {
      id: "track-12345",
      title: "Test Track",
      author: "Artist - Topic",
      authorId: "UC12345",
      duration: "03:30",
      albumId: "MPREb_abc123",
      albumTitle: "Test Album Title",
      img: "/LWF4k5RC55sN2n1gbhfSqeUen_qKNUyFdBL7Jvc_jc4mEfdIBT3En8EdjIwI8V_6yv2ncyQYFudqTShA8g",
      modified: 1234567890,
    };

    await putTrack(track);

    const retrieved = getTrack("track-12345");
    expect(retrieved).toBeDefined();
    expect(retrieved?.id).toBe("track-12345");
    expect(retrieved?.albumId).toBe("MPREb_abc123");
    expect(retrieved?.albumTitle).toBe("Test Album Title");
    expect(retrieved?.img).toBe(
      "/LWF4k5RC55sN2n1gbhfSqeUen_qKNUyFdBL7Jvc_jc4mEfdIBT3En8EdjIwI8V_6yv2ncyQYFudqTShA8g",
    );
    // Song drops legacy author/authorId and automatically migrates to artists[]
    expect(retrieved?.artists).toEqual([{ name: "Artist", id: "UC12345" }]);
    expect(retrieved?.author).toBeUndefined();
    expect(retrieved?.authorId).toBeUndefined();

    const all = getAllTracks();
    expect(all["track-12345"]).toBeDefined();
    expect(all["track-12345"].albumTitle).toBe("Test Album Title");
  });

  test("recordTrackPlay preserves albumId, albumTitle, and img on fresh tracks", async () => {
    const freshTrack: TrackItem = {
      id: "played-song-1",
      title: "Played Song",
      author: "Singer - Topic",
      authorId: "UCsinger",
      duration: "02:45",
      albumId: "OLAK5uy_sample",
      albumTitle: "Sample Album",
      img: "/img_sample_hash",
    };

    recordTrackPlay(freshTrack);

    const saved = getTrack("played-song-1");
    expect(saved).toBeDefined();
    expect(saved?.albumId).toBe("OLAK5uy_sample");
    expect(saved?.albumTitle).toBe("Sample Album");
    expect(saved?.img).toBe("/img_sample_hash");
    expect(saved?.artists).toEqual([{ name: "Singer", id: "UCsinger" }]);
    expect(saved?.author).toBeUndefined();
  });

  test("addToCollection enforces legitimate properties into trackStore", async () => {
    const trackItem: TrackItem = {
      id: "fav-song-1",
      title: "Favorite Song",
      artists: [
        { name: "Fav Artist", id: "UCfav" },
        { name: "Guest Artist", id: "UCguest" },
      ],
      duration: "04:10",
      albumId: "MPREb_fav123",
      albumTitle: "Fav Album",
      img: "/fav_artwork_hash",
    };

    addToCollection("favorites", [trackItem]);

    const collectionIds = getCollection("favorites");
    expect(collectionIds).toContain("fav-song-1");

    const trackInStore = getTrack("fav-song-1");
    expect(trackInStore).toBeDefined();
    expect(trackInStore?.albumId).toBe("MPREb_fav123");
    expect(trackInStore?.albumTitle).toBe("Fav Album");
    expect(trackInStore?.img).toBe("/fav_artwork_hash");
    expect(trackInStore?.artists).toHaveLength(2);
    expect(trackInStore?.artists?.[1].name).toBe("Guest Artist");
  });

  test("cleanseLibraryData does NOT strip albumId, albumTitle, or img", async () => {
    const trackWithAlbum: TrackItem = {
      id: "cleanse-test-1",
      title: "Cleanse Song",
      artists: [
        { name: "Artist", id: "UCartist" },
        { name: "Collab", id: "UCcollab" },
      ],
      duration: "03:00",
      albumId: "OLAK5uy_cleanse",
      albumTitle: "Cleanse Album",
      img: "/cleanse_thumb",
      modified: 1000,
    };

    addToCollection("favorites", [trackWithAlbum]);

    await cleanseLibraryData();

    const cleansedTrack = getTrack("cleanse-test-1");
    expect(cleansedTrack).toBeDefined();
    expect(cleansedTrack?.albumId).toBe("OLAK5uy_cleanse");
    expect(cleansedTrack?.albumTitle).toBe("Cleanse Album");
    expect(cleansedTrack?.img).toBe("/cleanse_thumb");
    expect(cleansedTrack?.artists).toHaveLength(2);
    expect(cleansedTrack?.artists?.[1].id).toBe("UCcollab");
  });

  test("fetchCollection loads items correctly when opening directly or on reload", async () => {
    const track: TrackItem = {
      id: "history-song-1",
      title: "History Song",
      artists: [{ name: "Artist", id: "UCartist" }],
      duration: "03:15",
      albumId: "OLAK5uy_history",
      albumTitle: "History Album",
      img: "/history_thumb",
    };

    addToCollection("history", [track]);

    // Simulate page reload or direct link: fetchCollection("history")
    await fetchCollection("history");

    expect(listStore.id).toBe("history");
    expect(listStore.list.length).toBe(1);
    expect((listStore.list[0] as TrackItem).id).toBe("history-song-1");
    expect((listStore.list[0] as TrackItem).albumTitle).toBe("History Album");
  });

  test("healTracks deduplicates calls and patches listStore.list in place", async () => {
    const track: TrackItem = {
      id: "heal-song-1",
      title: "Heal Song",
      artists: [{ name: "Singer", id: "UCsinger" }],
      duration: "03:00",
    };
    await putTrack(track);
    localStorage.setItem("library_favorites", JSON.stringify(["heal-song-1"]));
    await fetchCollection("favorites");

    let fetchCount = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCount++;
      return new Response(
        JSON.stringify({
          resolved: {
            "heal-song-1": {
              title: "Heal Song",
              artists: [{ name: "Singer", id: "UCsinger" }],
              img: "/healed_art",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as any;

    try {
      await healTracks(["heal-song-1"], "favorites");
      await healTracks(["heal-song-1"], "favorites");

      expect(fetchCount).toBe(1);
      expect(getTrack("heal-song-1")?.img).toBe("/healed_art");
      expect((listStore.list[0] as TrackItem).img).toBe("/healed_art");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("healTracks upgrades collapsed comma artist entries in place", async () => {
    const track: TrackItem = {
      id: "comma-song-1",
      title: "Collab Song",
      artists: [{ name: "Art1, Art2, Art3", id: "UC1" }],
      albumId: "MPREb_comma",
      albumTitle: "Collab Album",
      img: "/collab_art",
      duration: "03:20",
    };
    await putTrack(track);
    localStorage.setItem("library_history", JSON.stringify(["comma-song-1"]));
    await fetchCollection("history");

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          resolved: {
            "comma-song-1": {
              title: "Collab Song",
              artists: [
                { name: "Art1", id: "UC1" },
                { name: "Art2", id: "UC2" },
                { name: "Art3", id: "UC3" },
              ],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as any;

    try {
      await healTracks(["comma-song-1"], "history");

      expect(getTrack("comma-song-1")?.artists).toEqual([
        { name: "Art1", id: "UC1" },
        { name: "Art2", id: "UC2" },
        { name: "Art3", id: "UC3" },
      ]);
      expect((listStore.list[0] as TrackItem).artists).toEqual([
        { name: "Art1", id: "UC1" },
        { name: "Art2", id: "UC2" },
        { name: "Art3", id: "UC3" },
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("healTracks leaves track untouched when resolved metadata does not match track ID or title", async () => {
    const track: TrackItem = {
      id: "unlisted-track-1",
      title: "Not An Addict",
      author: "K's Choice",
      authorId: "UCkchoice",
      duration: "04:48",
    };
    await putTrack(track);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          resolved: {
            "unlisted-track-1": {
              title: "Main Yahaan Hoon",
              artists: [{ name: "Udit Narayan", id: "UCwrong" }],
              albumId: "MPREb_wrong",
              albumTitle: "Veer-Zaara",
              img: "/wrong_art",
              matchedSongId: "yqtGt2IjyKg",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as any;

    try {
      await healTracks(["unlisted-track-1"]);

      const stored = getTrack("unlisted-track-1");
      expect(stored?.title).toBe("Not An Addict");
      expect(stored?.author).toBe("K's Choice");
      expect(stored?.artists).toBeUndefined();
      expect(stored?.albumId).toBeUndefined();
      expect(stored?.albumTitle).toBeUndefined();
      expect(stored?.img).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("batch putTracks and deleteTracks work as expected", async () => {
    const t1: TrackItem = {
      id: "batch-1",
      title: "T1",
      author: "A1",
      authorId: "U1",
      duration: "01:00",
      albumId: "alb-1",
    };
    const t2: TrackItem = {
      id: "batch-2",
      title: "T2",
      author: "A2",
      authorId: "U2",
      duration: "02:00",
      img: "/thumb-2",
    };

    await putTracks([t1, t2]);
    expect(getTrack("batch-1")?.albumId).toBe("alb-1");
    expect(getTrack("batch-2")?.img).toBe("/thumb-2");

    await deleteTracks(["batch-1"]);
    expect(getTrack("batch-1")).toBeUndefined();
    expect(getTrack("batch-2")).toBeDefined();
  });

  test("getSongData resolves from Moods-And-Genres-Dataset with canonical metadata", async () => {
    // 0--oFf-QEQE exists in Moods-And-Genres-Dataset songs/30.json
    const res = await getSongData(["0--oFf-QEQE"]);

    expect(res.resolved["0--oFf-QEQE"]).toBeDefined();
    const data = res.resolved["0--oFf-QEQE"];
    expect(data.title).toBe("In My Neighborhood");
    expect(data.artists).toBeDefined();
    expect(data.artists[0].name).toBe("Bubble Guppies Cast");
    expect(data.albumId).toBe("MPREb_cO7qy0r28oR");
    expect(data.albumTitle).toBeDefined();
    expect(data.img).toBe(
      "/LWF4k5RC55sN2n1gbhfSqeUen_qKNUyFdBL7Jvc_jc4mEfdIBT3En8EdjIwI8V_6yv2ncyQYFudqTShA8g",
    );
  }, 15000);

  test("getSongData splits collapsed dataset multi-artist credits into individual items", async () => {
    // 0-1pvO-qNgI has comma-joined author in Moods-And-Genres-Dataset tracks/30.json
    const res = await getSongData(["0-1pvO-qNgI"]);

    const data = res.resolved["0-1pvO-qNgI"];
    expect(data).toBeDefined();
    expect(data.artists).toEqual([
      { name: "Asha Bhosle", id: "UCbp5cZLtFE6y7XdhvJeT0Qw" },
      { name: "Aditya Narayan", id: "UCyc0BIDGTNCl6e4qe0l6zLw" },
      { name: "Richa Sharma", id: "UCMVK08yx952MforfWeGSc-A" },
    ]);
  }, 15000);

  test("getSongData does not substitute unrelated search results for unlisted IDs", async () => {
    // 1TE97LZfrA0 is unlisted and must fail cleanly instead of resolving an arbitrary top search hit
    const res = await getSongData(["1TE97LZfrA0"]);

    expect(res.resolved["1TE97LZfrA0"]).toBeUndefined();
    expect(res.failed).toContain("1TE97LZfrA0");
  }, 15000);
});
