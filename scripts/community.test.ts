import { describe, expect, test } from "bun:test";
import {
  compressAudioFormats,
  expandAudioFormats,
  extractStreamExpiry,
} from "../src/modules/community";

describe("community stream stub compression", () => {
  test("roundtrips audio formats sharing common params with varying deltas", () => {
    const expire = Math.floor(Date.now() / 1000) + 3600;
    const formats: AudioStream[] = [
      {
        url: `https://invidious.example/videoplayback?expire=${expire}&ei=abc&ip=1.2.3.4&id=o-xyz&itag=249&clen=1000&sig=s1`,
        type: 'audio/webm; codecs="opus"',
        bitrate: "50000",
        encoding: "opus",
        clen: "1000",
        resolution: "",
        quality: "",
      },
      {
        url: `https://invidious.example/videoplayback?expire=${expire}&ei=abc&ip=1.2.3.4&id=o-xyz&itag=251&clen=2000&sig=s2`,
        type: 'audio/webm; codecs="opus"',
        bitrate: "128000",
        encoding: "opus",
        clen: "2000",
        resolution: "",
        quality: "",
      },
    ];

    const stub = compressAudioFormats(formats);
    expect(stub).not.toBeNull();
    expect(stub!.base).toBe("https://invidious.example/videoplayback");
    expect(stub!.common.expire).toBe(String(expire));
    expect(stub!.common.ei).toBe("abc");
    expect(stub!.common.ip).toBe("1.2.3.4");
    expect(stub!.common.id).toBe("o-xyz");
    expect(stub!.common.itag).toBeUndefined();
    expect(stub!.common.clen).toBeUndefined();
    expect(stub!.common.sig).toBeUndefined();

    expect(stub!.formats[0].clen).toBeUndefined();
    expect(stub!.formats[1].clen).toBeUndefined();

    const expanded = expandAudioFormats(stub!);
    expect(expanded.length).toBe(2);
    expect(expanded[0].clen).toBe("1000");
    expect(expanded[1].clen).toBe("2000");

    const url0 = new URL(expanded[0].url);
    const url1 = new URL(expanded[1].url);
    expect(url0.searchParams.get("itag")).toBe("249");
    expect(url0.searchParams.get("clen")).toBe("1000");
    expect(url0.searchParams.get("sig")).toBe("s1");
    expect(url1.searchParams.get("itag")).toBe("251");
    expect(url1.searchParams.get("clen")).toBe("2000");
    expect(url1.searchParams.get("sig")).toBe("s2");
    expect(url0.searchParams.get("expire")).toBe(String(expire));
  });

  test("returns null when formats have different origins", () => {
    const formats = [
      {
        url: "https://a.example/videoplayback?itag=249",
        type: "audio/webm",
        bitrate: "50000",
      },
      {
        url: "https://b.example/videoplayback?itag=251",
        type: "audio/webm",
        bitrate: "128000",
      },
    ] as AudioStream[];

    expect(compressAudioFormats(formats)).toBeNull();
  });

  test("preserves video formats with resolution/quality and ignores unrelated types", () => {
    const formats = [
      {
        url: "https://inv.example/videoplayback?itag=18&expire=9999999999&clen=5000",
        type: 'video/mp4; codecs="avc1.42001E"',
        bitrate: "500000",
        clen: "5000",
        resolution: "360p",
        quality: "medium",
      },
      {
        url: "https://inv.example/videoplayback?itag=251&expire=9999999999&clen=2000&xtags=drc%3D1",
        type: "audio/webm",
        bitrate: "128000",
        clen: "2000",
      },
      {
        url: "https://inv.example/videoplayback?itag=999&expire=9999999999",
        type: "text/plain",
        bitrate: "0",
      },
    ] as AudioStream[];

    const stub = compressAudioFormats(formats);
    expect(stub).not.toBeNull();
    expect(stub!.formats.length).toBe(2);
    expect(stub!.formats[0].type).toStartWith("video/mp4");
    expect(stub!.formats[0].resolution).toBe("360p");
    expect(stub!.formats[0].quality).toBe("medium");
    expect(stub!.formats[0].clen).toBeUndefined();
    expect(stub!.formats[1].type).toBe("audio/webm");

    const expanded = expandAudioFormats(stub!);
    expect(expanded[0].resolution).toBe("360p");
    expect(expanded[0].quality).toBe("medium");
    expect(expanded[0].clen).toBe("5000");
    expect(expanded[1].url).toContain("xtags=drc%3D1");
    expect(expanded[1].clen).toBe("2000");
  });
});

describe("extractStreamExpiry", () => {
  test("uses earliest URL expire minus 10m buffer", () => {
    const now = 1_700_000_000;
    const urls = [
      `https://inv.example/v?expire=${now + 7200}`,
      `https://inv.example/v?expire=${now + 3600}`,
    ];
    expect(extractStreamExpiry(urls, now)).toBe(now + 3600 - 600);
  });

  test("caps expiry at 6 hours from now", () => {
    const now = 1_700_000_000;
    const urls = [`https://inv.example/v?expire=${now + 86400}`];
    expect(extractStreamExpiry(urls, now)).toBe(now + 6 * 3600);
  });

  test("falls back to 3 hours when expire param is missing", () => {
    const now = 1_700_000_000;
    const urls = ["https://inv.example/v?itag=251"];
    expect(extractStreamExpiry(urls, now)).toBe(now + 3 * 3600);
  });
});
