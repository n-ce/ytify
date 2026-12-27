import { describe, expect, test } from "bun:test";
import { md5 } from "../src/modules/navidrome/md5";
import {
  computeSubsonicAuth,
  isNavidromeId,
  makeNdAlbumId,
  makeNdArtistId,
  makeNdGenreId,
  makeNdPlaylistId,
  makeNdTrackId,
  normalizeServerUrl,
  parseNdId,
} from "../src/modules/navidrome/config";
import {
  buildSubsonicUrl,
  formatCodecBadge,
  isHiResAudio,
  normalizeCodec,
} from "../src/modules/navidrome/client";
import {
  computeCodecFacets,
  countAlbumCodecs,
  countTrackCodecs,
  filterAndSortAlbums,
  filterAndSortArtists,
  filterAndSortTracks,
} from "../src/modules/navidrome/indexDb";
import { generateImageUrl, hostResolver } from "../src/utils";
import type {
  IndexedNavidromeAlbum,
  IndexedNavidromeArtist,
  IndexedNavidromeTrack,
  NavidromeConfig,
} from "../src/modules/navidrome/types";

describe("navidrome md5 (RFC 1321)", () => {
  test("matches standard test vectors", () => {
    expect(md5("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5("a")).toBe("0cc175b9c0f1b6a831c399e269772661");
    expect(md5("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5("message digest")).toBe("f96b697d7cb7938d525a2f31aaf161d0");
    expect(md5("abcdefghijklmnopqrstuvwxyz")).toBe(
      "c3fcd3d76192e4007dfb496cca67e13b",
    );
  });

  test("computes Subsonic salted token auth", () => {
    const auth = computeSubsonicAuth("secret", "abc123");
    expect(auth.salt).toBe("abc123");
    expect(auth.token).toBe(md5("secretabc123"));
  });
});

describe("navidrome config & id helpers", () => {
  test("normalizes server URLs", () => {
    expect(normalizeServerUrl("http://localhost:4533/")).toBe(
      "http://localhost:4533",
    );
    expect(normalizeServerUrl("localhost:4533///")).toBe(
      "http://localhost:4533",
    );
    expect(normalizeServerUrl("https://music.example.com/nd/")).toBe(
      "https://music.example.com/nd",
    );
    expect(normalizeServerUrl("")).toBe("");
  });

  test("round-trips namespaced nd: IDs", () => {
    expect(isNavidromeId("nd:abc123")).toBe(true);
    expect(isNavidromeId("dQw4w9WgXcQ")).toBe(false);

    expect(parseNdId(makeNdTrackId("song1"))).toEqual({
      kind: "track",
      rawId: "song1",
    });
    expect(parseNdId(makeNdAlbumId("alb1"))).toEqual({
      kind: "album",
      rawId: "alb1",
    });
    expect(parseNdId(makeNdArtistId("art1"))).toEqual({
      kind: "artist",
      rawId: "art1",
    });
    expect(parseNdId(makeNdPlaylistId("pl1"))).toEqual({
      kind: "playlist",
      rawId: "pl1",
    });
    expect(parseNdId(makeNdGenreId("Jazz / Fusion"))).toEqual({
      kind: "genre",
      rawId: "Jazz / Fusion",
    });
    expect(parseNdId("regularId")).toBeNull();
  });

  test("builds OpenSubsonic URLs", () => {
    const cfg: NavidromeConfig = {
      url: "http://localhost:4533",
      username: "alice",
      salt: "salt1",
      token: "tok1",
      transcodeFormat: "raw",
      maxBitRate: 0,
      scrobble: true,
      showFormatBadge: true,
      lastIndexedAt: 0,
      serverVersion: "",
      serverType: "",
      openSubsonic: true,
    };
    const u = new URL(
      buildSubsonicUrl("stream", { id: "s1", format: "raw" }, cfg),
    );
    expect(u.origin + u.pathname).toBe(
      "http://localhost:4533/rest/stream.view",
    );
    expect(u.searchParams.get("u")).toBe("alice");
    expect(u.searchParams.get("t")).toBe("tok1");
    expect(u.searchParams.get("s")).toBe("salt1");
    expect(u.searchParams.get("v")).toBe("1.16.1");
    expect(u.searchParams.get("c")).toBe("ytify");
    expect(u.searchParams.get("f")).toBe("json");
    expect(u.searchParams.get("format")).toBe("raw");

    const s3 = new URL(
      buildSubsonicUrl("search3", { query: "", songCount: 500 }, cfg),
    );
    expect(s3.searchParams.has("query")).toBe(true);
    expect(s3.searchParams.get("query")).toBe("");
  });
});

describe("navidrome codecs & image passthrough", () => {
  test("normalizes audio codecs and hi-res flags", () => {
    expect(normalizeCodec("flac")).toBe("flac");
    expect(normalizeCodec("opus", "audio/ogg; codecs=opus")).toBe("opus");
    expect(normalizeCodec("oga")).toBe("ogg");
    expect(normalizeCodec("m4a", "audio/mp4")).toBe("aac");
    expect(normalizeCodec("m4a", "audio/alac")).toBe("alac");
    expect(normalizeCodec("WAV")).toBe("wav");
    expect(normalizeCodec("dsf")).toBe("dsf");

    expect(isHiResAudio(24, 48000)).toBe(true);
    expect(isHiResAudio(16, 96000)).toBe(true);
    expect(isHiResAudio(16, 44100)).toBe(false);

    expect(
      formatCodecBadge({
        suffix: "flac",
        bitDepth: 24,
        samplingRate: 96000,
      }),
    ).toBe("FLAC 24/96");
    expect(formatCodecBadge({ suffix: "opus", bitRate: 160 })).toBe("OPUS 160");
  });

  test("generateImageUrl passes absolute URLs through unchanged", () => {
    const direct = "http://localhost:4533/rest/getCoverArt.view?id=a1&size=360";
    expect(generateImageUrl(direct, "mq", true)).toBe(direct);
    expect(generateImageUrl("dQw4w9WgXcQ", "mq", false)).toContain("wsrv.nl");
  });

  test("hostResolver maps nd: tracks to ?nd= instead of ?s=nd:", () => {
    expect(hostResolver("/watch?v=nd:abc123", "http://localhost:3000")).toBe(
      "http://localhost:3000?nd=abc123",
    );
    expect(hostResolver("/watch?v=dQw4w9WgXcQ", "http://localhost:3000")).toBe(
      "http://localhost:3000?s=dQw4w9WgXcQ",
    );
  });
});

describe("navidrome index filtering, sorting & facets", () => {
  const tracks: IndexedNavidromeTrack[] = [
    {
      id: "t1",
      title: "Blue in Green",
      artist: "Miles Davis",
      artistId: "ar1",
      album: "Kind of Blue",
      albumId: "al1",
      coverArt: "al1",
      duration: 327,
      codec: "flac",
      suffix: "flac",
      contentType: "audio/flac",
      bitRate: 1500,
      bitDepth: 24,
      samplingRate: 96000,
      size: 100,
      year: 1959,
      genre: "Jazz",
      track: 3,
      discNumber: 1,
      playCount: 12,
      starred: true,
      createdAt: 200,
      isHiRes: true,
    },
    {
      id: "t2",
      title: "Night Ride",
      artist: "Kavinsky",
      artistId: "ar2",
      album: "OutRun",
      albumId: "al2",
      coverArt: "al2",
      duration: 240,
      codec: "opus",
      suffix: "opus",
      contentType: "audio/ogg; codecs=opus",
      bitRate: 160,
      bitDepth: 0,
      samplingRate: 48000,
      size: 50,
      year: 2013,
      genre: "Synthwave",
      track: 1,
      discNumber: 1,
      playCount: 30,
      starred: false,
      createdAt: 300,
      isHiRes: false,
    },
    {
      id: "t3",
      title: "Café Track",
      artist: "Indie Band",
      artistId: "ar3",
      album: "Sessions",
      albumId: "al3",
      coverArt: "al3",
      duration: 180,
      codec: "dsf",
      suffix: "dsf",
      contentType: "audio/dsf",
      bitRate: 5600,
      bitDepth: 1,
      samplingRate: 2822400,
      size: 200,
      year: 2022,
      genre: "Acoustic",
      track: 1,
      discNumber: 1,
      playCount: 2,
      starred: false,
      createdAt: 100,
      isHiRes: true,
    },
  ];

  const albums: IndexedNavidromeAlbum[] = [
    {
      id: "al1",
      name: "Kind of Blue",
      artist: "Miles Davis",
      artistId: "ar1",
      coverArt: "al1",
      songCount: 5,
      duration: 2700,
      year: 1959,
      genre: "Jazz",
      playCount: 12,
      starred: true,
      createdAt: 200,
      playedAt: 500,
      codecs: ["flac"],
      hasHiRes: true,
    },
    {
      id: "al2",
      name: "OutRun",
      artist: "Kavinsky",
      artistId: "ar2",
      coverArt: "al2",
      songCount: 13,
      duration: 3000,
      year: 2013,
      genre: "Synthwave",
      playCount: 30,
      starred: false,
      createdAt: 300,
      playedAt: 400,
      codecs: ["opus", "mp3"],
      hasHiRes: false,
    },
  ];

  const artists: IndexedNavidromeArtist[] = [
    {
      id: "ar1",
      name: "Miles Davis",
      coverArt: "ar1",
      albumCount: 5,
      starred: true,
      codecs: ["flac"],
      hasHiRes: true,
    },
    {
      id: "ar2",
      name: "Kavinsky",
      coverArt: "ar2",
      albumCount: 2,
      starred: false,
      codecs: ["opus", "mp3"],
      hasHiRes: false,
    },
  ];

  test("computes primary + dynamic extra codec facets", () => {
    const { counts, hiResCount } = countTrackCodecs(tracks);
    expect(hiResCount).toBe(2);
    const facets = computeCodecFacets(counts);
    expect(facets.slice(0, 6).map((f) => f.key)).toEqual([
      "opus",
      "flac",
      "mp3",
      "aac",
      "wav",
      "ogg",
    ]);
    expect(facets.find((f) => f.key === "dsf")).toEqual({
      key: "dsf",
      label: "DSF",
      count: 1,
    });
  });

  test("filters and sorts tracks, albums, and artists", () => {
    expect(
      filterAndSortTracks(tracks, {
        query: "cafe",
        codec: "all",
        sort: "name",
        order: "asc",
      }).map((t) => t.id),
    ).toEqual(["t3"]);

    expect(
      filterAndSortTracks(tracks, {
        query: "",
        codec: "hires",
        sort: "bitrate",
        order: "desc",
      }).map((t) => t.id),
    ).toEqual(["t3", "t1"]);

    expect(countAlbumCodecs(albums).counts.get("mp3")).toBe(1);
    expect(
      filterAndSortAlbums(albums, {
        query: "",
        codec: "opus",
        sort: "recent",
        order: "desc",
      }).map((a) => a.id),
    ).toEqual(["al2"]);

    expect(
      filterAndSortArtists(artists, {
        query: "",
        codec: "flac",
        sort: "albums",
        order: "desc",
      }).map((a) => a.id),
    ).toEqual(["ar1"]);
  });
});
