// Mock browser globals for test environment
if (typeof (globalThis as any).location === "undefined") {
  (globalThis as any).location = new URL("https://ytify.app/");
}
if (typeof (globalThis as any).history === "undefined") {
  (globalThis as any).history = {
    state: {},
    replaceState: (state: unknown, _title: string, url?: string | URL) => {
      (globalThis as any).history.state = state;
      if (url !== undefined) {
        (globalThis as any).location = new URL(
          String(url),
          (globalThis as any).location.href,
        );
      }
    },
  };
}
if (typeof (globalThis as any).document === "undefined") {
  (globalThis as any).document = {
    title: "",
    activeElement: null,
    documentElement: { lang: "en", style: { setProperty: () => {} } },
  };
}
if (typeof (globalThis as any).Audio === "undefined") {
  (globalThis as any).Audio = class {
    currentTime = 0;
    volume = 1;
    play = async () => {};
    pause = () => {};
    addEventListener = () => {};
  };
}
if (typeof (globalThis as any).navigator === "undefined") {
  (globalThis as any).navigator = {
    language: "en-US",
    mediaCapabilities: {
      decodingInfo: async () => ({ supported: true }),
    },
  };
} else if (!(globalThis as any).navigator.mediaCapabilities) {
  (globalThis as any).navigator.mediaCapabilities = {
    decodingInfo: async () => ({ supported: true }),
  };
}

import { describe, expect, test, beforeEach } from "bun:test";
import { store, setStore, params, updateParam } from "../src/store";
import { applyMetadata } from "../src/modules/playback";
import {
  getSavedProgress,
  setSavedProgress,
  removeSavedProgress,
  PROGRESS_TTL_MS,
} from "../src/utils";

const memoryStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
  (globalThis as any).localStorage = {
    get length() {
      return memoryStorage.size;
    },
    key: (i: number) => Array.from(memoryStorage.keys())[i] ?? null,
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memoryStorage.set(k, v);
    },
    removeItem: (k: string) => {
      memoryStorage.delete(k);
    },
    clear: () => {
      memoryStorage.clear();
    },
  };
}

describe("player save progress and URL params", () => {
  beforeEach(() => {
    localStorage.clear();
    updateParam("s");
    updateParam("t");
    setStore((s) => {
      s.player.saveProgress = false;
    });
  });

  test("saveProgress defaults to false when t param is absent", () => {
    expect(store.player.saveProgress).toBe(false);
    expect(params.has("s")).toBe(false);
    expect(params.has("t")).toBe(false);
  });

  test("enabling save progress adds ?s= and ?t= params", () => {
    setStore((s) => {
      s.player.stream = {
        id: "video123",
        title: "Podcast Ep 1",
        author: "Creator",
        authorId: "creator123",
        duration: "10:00",
      };
      s.player.currentTime = 42;
      // Simulate clicking save progress button to turn it ON
      s.player.saveProgress = true;
    });
    if (store.player.stream.id) updateParam("s", store.player.stream.id);
    updateParam("t", store.player.currentTime.toString());

    expect(store.player.saveProgress).toBe(true);
    expect(params.get("s")).toBe("video123");
    expect(params.get("t")).toBe("42");
  });

  test("disabling save progress removes both ?s= and ?t= params", () => {
    // Setup enabled state
    setStore((s) => {
      s.player.saveProgress = true;
    });
    updateParam("s", "video123");
    updateParam("t", "42");
    expect(params.has("s")).toBe(true);
    expect(params.has("t")).toBe(true);

    // Simulate clicking save progress button to turn it OFF
    setStore((s) => {
      s.player.saveProgress = false;
    });
    updateParam("t");
    updateParam("s");

    expect(store.player.saveProgress).toBe(false);
    expect(params.has("s")).toBe(false);
    expect(params.has("t")).toBe(false);
  });

  test("applyMetadata on music track automatically resets saveProgress and removes ?s= and ?t=", async () => {
    // Enabled for podcast
    setStore((s) => {
      s.player.saveProgress = true;
    });
    updateParam("s", "podcast123");
    updateParam("t", "99");

    // Next track is a music track
    await applyMetadata({
      id: "music456",
      title: "Song Title",
      author: "Artist - Topic",
      authorId: "artist456",
      duration: "03:30",
    });

    expect(store.player.isMusic).toBe(true);
    expect(store.player.saveProgress).toBe(false);
    expect(params.has("s")).toBe(false);
    expect(params.has("t")).toBe(false);
  });

  test("persists progress timestamps in localStorage and deletes on removal", () => {
    const now = 1_000_000;
    setSavedProgress("vidA", 123.7, now);
    expect(getSavedProgress("vidA", now)).toBe(123);

    // Zero or negative removes the entry.
    setSavedProgress("vidA", 0, now);
    expect(getSavedProgress("vidA", now)).toBeNull();

    setSavedProgress("vidB", 45, now);
    removeSavedProgress("vidB", now);
    expect(getSavedProgress("vidB", now)).toBeNull();
    expect(localStorage.getItem("savedProgress")).toBeNull();
  });

  test("expires saved progress entries after 7 days", () => {
    const start = 1_000_000;
    setSavedProgress("oldVid", 90, start);
    setSavedProgress("freshVid", 60, start + PROGRESS_TTL_MS - 1000);

    const checkAt = start + PROGRESS_TTL_MS;
    expect(getSavedProgress("oldVid", checkAt)).toBeNull();
    expect(getSavedProgress("freshVid", checkAt)).toBe(60);
  });
});
