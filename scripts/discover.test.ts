import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  cacheArtistFeaturedOn,
  computePersonalizedDiscovery,
  type MgrIndex,
} from "../src/modules/discover";

describe("discover MGR bridge", () => {
  const originalLS = (globalThis as any).localStorage;

  beforeEach(() => {
    const map = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  });

  afterEach(() => {
    (globalThis as any).localStorage = originalLS;
  });

  test("connects artist featuredOn -> mood/genre -> sibling playlists and genre albums", () => {
    cacheArtistFeaturedOn("UC_kRDKYrUlrbtrSiyu5Tflg", [
      {
        id: "RDCLAK_DAFT",
        name: "Presenting Daft Punk",
        img: "/abc",
        author: "",
        type: "playlist",
      },
    ]);

    const mgr: MgrIndex = {
      generatedAt: "2026-12-30T00:00:00Z",
      categories: {
        electronic: { name: "Electronic", kind: "genre", params: "p1" },
        chill: { name: "Chill", kind: "mood", params: "p2" },
        rock: { name: "Rock", kind: "genre", params: "p3" },
      },
      playlists: {
        RDCLAK_DAFT: {
          name: "Presenting Daft Punk",
          img: "/abc",
          moods: [{ cat: "chill", shelf: "Deep grooves" }],
          genres: ["electronic"],
        },
        RDCLAK_SIBLING: {
          name: "French Touch Essentials",
          img: "/def",
          moods: [{ cat: "chill", shelf: "Deep grooves" }],
          genres: ["electronic"],
        },
        RDCLAK_OTHER: {
          name: "Classic Rock",
          img: "/ghi",
          moods: [],
          genres: ["rock"],
        },
      },
      albums: {
        MPREb_ELEC: {
          name: "Cross",
          img: "/alb1",
          author: "Justice",
          year: "2007",
          genres: ["electronic"],
        },
        MPREb_ROCK: {
          name: "Led Zeppelin IV",
          img: "/alb2",
          author: "Led Zeppelin",
          year: "1971",
          genres: ["rock"],
        },
      },
    };

    const result = computePersonalizedDiscovery(mgr, [
      "UC_kRDKYrUlrbtrSiyu5Tflg",
    ]);

    expect(result.featuredPlaylists.map((p) => p.id)).toEqual(["RDCLAK_DAFT"]);
    expect(result.siblingPlaylists.map((p) => p.id)).toEqual([
      "RDCLAK_SIBLING",
    ]);
    expect(result.genreAlbums.map((a) => a.id)).toEqual(["MPREb_ELEC"]);
    expect(result.matchedLabels).toEqual(["Electronic", "Chill"]);
  });

  test("normalizes bare MGR thumbnail tokens with a leading slash", () => {
    const barePlaylistToken =
      "H9_OX9IBemGYEMGk6F72QNp0Byc7LcIMeHoi1rxQuIl0p-_qoqSvYVRNCN3cLGksxotO0H9UTimNhsE";
    const bareAlbumToken =
      "a6NeQTK0zbypag_lWiLooouZmZKXFEUyZbhmlBMnVqcw-I-DpOl4xCFgXb2MRxa8E_wUAGod6gzCPF0";

    cacheArtistFeaturedOn("UC_test", [
      {
        id: "RDCLAK_SEED",
        name: "Seed Playlist",
        img: "/abc",
        author: "",
        type: "playlist",
      },
    ]);

    const mgr: MgrIndex = {
      generatedAt: "2026-12-30T00:00:00Z",
      categories: {
        pop: { name: "Pop", kind: "genre", params: "p1" },
      },
      playlists: {
        RDCLAK_SEED: {
          name: "Seed Playlist",
          img: barePlaylistToken,
          moods: [],
          genres: ["pop"],
        },
        RDCLAK_SIBLING: {
          name: "Pop Hits",
          img: barePlaylistToken,
          moods: [],
          genres: ["pop"],
        },
      },
      albums: {
        MPREb_POP: {
          name: "Pop Album",
          img: bareAlbumToken,
          author: "Artist",
          genres: ["pop"],
        },
      },
    };

    const result = computePersonalizedDiscovery(mgr, ["UC_test"]);

    expect(result.siblingPlaylists[0]?.img).toBe(`/${barePlaylistToken}`);
    expect(result.genreAlbums[0]?.img).toBe(`/${bareAlbumToken}`);
  });
});
