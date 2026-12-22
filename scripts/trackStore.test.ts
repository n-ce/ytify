import { describe, expect, test, beforeEach } from "bun:test";
import {
  clearTracks,
  deleteTracks,
  getAllTracks,
  getTrack,
  hasTrack,
  putTrack,
  putTracks,
  replaceAllTracks,
} from "../src/modules/trackStore";

const makeTrack = (id: string, title = `Track ${id}`): TrackItem => ({
  id,
  title,
  duration: "3:00",
  author: "Artist - Topic",
  authorId: "UC123",
  modified: 1000,
});

describe("trackStore (in-memory fallback when indexedDB is unavailable)", () => {
  beforeEach(async () => {
    await clearTracks();
  });

  test("putTrack, getTrack, hasTrack", async () => {
    expect(hasTrack("abc12345678")).toBe(false);
    expect(getTrack("abc12345678")).toBeUndefined();

    const t = makeTrack("abc12345678", "Hello");
    await putTrack(t);

    expect(hasTrack("abc12345678")).toBe(true);
    expect(getTrack("abc12345678")?.title).toBe("Hello");
  });

  test("putTracks stores batch and skips invalid entries", async () => {
    await putTracks([
      makeTrack("id000000001"),
      { id: "", title: "Bad", duration: "", author: "", authorId: "" },
      makeTrack("id000000002"),
    ]);

    const all = getAllTracks();
    expect(Object.keys(all).sort()).toEqual(["id000000001", "id000000002"]);
  });

  test("deleteTracks removes only specified ids", async () => {
    await putTracks([
      makeTrack("id000000001"),
      makeTrack("id000000002"),
      makeTrack("id000000003"),
    ]);

    await deleteTracks(["id000000002"]);

    expect(hasTrack("id000000001")).toBe(true);
    expect(hasTrack("id000000002")).toBe(false);
    expect(hasTrack("id000000003")).toBe(true);
  });

  test("replaceAllTracks swaps entire map", async () => {
    await putTrack(makeTrack("old00000001"));

    await replaceAllTracks({
      new00000001: makeTrack("new00000001", "New One"),
      new00000002: makeTrack("new00000002", "New Two"),
    });

    expect(hasTrack("old00000001")).toBe(false);
    expect(getTrack("new00000001")?.title).toBe("New One");
    expect(Object.keys(getAllTracks())).toHaveLength(2);
  });
});
