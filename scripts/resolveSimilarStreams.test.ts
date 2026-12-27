import { describe, expect, test } from "bun:test";
import { pickBestSimilarMatch } from "../src/modules/resolveSimilarStreams";

const song = (id: string, title: string, author: string): YTItem => ({
  id,
  title,
  author,
  authorId: "UC" + id,
  duration: "03:30",
  type: "song",
});

describe("pickBestSimilarMatch", () => {
  test("rejects songs where the title matches but the artist is unrelated", () => {
    const results = [
      song("1", "Creep", "Some Random Band - Topic"),
      song("2", "Creep", "Stone Temple Pilots - Topic"),
    ];
    expect(
      pickBestSimilarMatch(results, { title: "Creep", artist: "Radiohead" }),
    ).toBeNull();
  });

  test("rejects karaoke, cover, and sped-up versions unless requested", () => {
    const results = [
      song("1", "Yellow (Karaoke Version)", "Coldplay - Topic"),
      song("2", "Yellow (Acoustic Cover)", "Coldplay - Topic"),
      song("3", "Yellow (Sped Up)", "Coldplay - Topic"),
    ];
    expect(
      pickBestSimilarMatch(results, { title: "Yellow", artist: "Coldplay" }),
    ).toBeNull();
  });

  test("matches collaborations and prefers exact artist + Topic", () => {
    const results = [
      song("1", "Under Pressure (Live)", "Queen"),
      song("2", "Under Pressure", "Queen - Topic"),
    ];
    const match = pickBestSimilarMatch(results, {
      title: "Under Pressure",
      artist: "Queen & David Bowie",
    });
    expect(match?.id).toBe("2");
  });

  test("ignores diacritics and Topic suffix when matching", () => {
    const results = [song("1", "Déjà Vu", "Beyoncé - Topic")];
    const match = pickBestSimilarMatch(results, {
      title: "Deja Vu",
      artist: "Beyonce",
    });
    expect(match?.id).toBe("1");
  });
});
