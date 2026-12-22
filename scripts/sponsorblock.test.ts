// Mock browser globals for test environment
if (typeof (globalThis as any).location === "undefined") {
  (globalThis as any).location = new URL("https://ytify.app/");
}
if (typeof (globalThis as any).document === "undefined") {
  (globalThis as any).document = {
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

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { flush } from "solid-js";
import { store, setStore } from "../src/store";
import {
  fetchSponsorSegments,
  checkSponsorBlock,
  clearSponsorSegments,
} from "../src/modules/sponsorBlock";

describe("sponsorBlock module", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setStore((s) => {
      s.config.sponsorblock = true;
      s.player.isMusic = false;
    });
    flush();
    clearSponsorSegments();
    store.player.audio.currentTime = 0;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearSponsorSegments();
    setStore((s) => {
      s.config.sponsorblock = false;
    });
    flush();
  });

  test("fetches and sets segments correctly", async () => {
    globalThis.fetch = (async (url: string) => {
      expect(url).toContain("videoID=test123");
      return new Response(
        JSON.stringify([
          { category: "sponsor", segment: [30, 60] },
          { category: "intro", segment: [0, 10] },
        ]),
        { status: 200 },
      );
    }) as any;

    await fetchSponsorSegments("test123");

    // Intro segment (0 - 10): at 0s, skips to 10s
    store.player.audio.currentTime = 0;
    checkSponsorBlock(0);
    expect(store.player.audio.currentTime).toBe(10);

    // Normal section (15s): no skip
    store.player.audio.currentTime = 15;
    checkSponsorBlock(15);
    expect(store.player.audio.currentTime).toBe(15);

    // Sponsor segment (30 - 60): at 35s, skips to 60s
    store.player.audio.currentTime = 35;
    checkSponsorBlock(35);
    expect(store.player.audio.currentTime).toBe(60);
  });

  test("skips fetching and skipping for - Topic authors", async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(
        JSON.stringify([{ category: "sponsor", segment: [10, 20] }]),
        { status: 200 },
      );
    }) as any;

    await fetchSponsorSegments("music123", "Some Artist - Topic");

    expect(fetchCalled).toBe(false);
    store.player.audio.currentTime = 12;
    checkSponsorBlock(12);
    expect(store.player.audio.currentTime).toBe(12);
  });

  test("never skips while store.player.isMusic is true", async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify([{ category: "sponsor", segment: [10, 20] }]),
        { status: 200 },
      );
    }) as any;

    await fetchSponsorSegments("test123");
    store.player.isMusic = true;

    store.player.audio.currentTime = 12;
    checkSponsorBlock(12);
    expect(store.player.audio.currentTime).toBe(12);
  });

  test("does nothing when store.config.sponsorblock is false", async () => {
    store.config.sponsorblock = false;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(
        JSON.stringify([{ category: "sponsor", segment: [10, 20] }]),
        { status: 200 },
      );
    }) as any;

    await fetchSponsorSegments("test123");
    expect(fetchCalled).toBe(false);
    store.player.audio.currentTime = 12;
    checkSponsorBlock(12);
    expect(store.player.audio.currentTime).toBe(12);
  });

  test("clearSponsorSegments resets segments and aborts pending fetch", async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify([{ category: "sponsor", segment: [10, 20] }]),
        { status: 200 },
      );
    }) as any;

    await fetchSponsorSegments("test123");
    clearSponsorSegments();

    store.player.audio.currentTime = 15;
    checkSponsorBlock(15);
    expect(store.player.audio.currentTime).toBe(15);
  });
});
