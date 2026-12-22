// Mock browser globals for test environment
if (typeof (globalThis as any).location === "undefined") {
  (globalThis as any).location = new URL("https://ytify.app/");
}
if (typeof (globalThis as any).history === "undefined") {
  (globalThis as any).history = {
    state: {},
    replaceState: () => {},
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

describe("player save progress and URL params", () => {
  beforeEach(() => {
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
});
