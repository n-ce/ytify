import { describe, expect, test } from "bun:test";
import {
  compressAudioFormats,
  expandAudioFormats,
  extractStreamExpiry,
} from "../src/modules/community";
import { validateSubmission } from "../netlify/edge-functions/community";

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
    expect(typeof stub!.common).toBe("string");
    const commonParams = new URLSearchParams(stub!.common as string);
    expect(commonParams.get("expire")).toBe(String(expire));
    expect(commonParams.get("ei")).toBe("abc");
    expect(commonParams.get("ip")).toBe("1.2.3.4");
    expect(commonParams.get("id")).toBe("o-xyz");
    expect(commonParams.get("itag")).toBeNull();
    expect(commonParams.get("clen")).toBeNull();
    expect(commonParams.get("sig")).toBeNull();
    expect(typeof stub!.formats[0].d).toBe("string");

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

  test("expands legacy object-encoded common and d stubs cleanly", () => {
    const expanded = expandAudioFormats({
      base: "https://invidious.example/videoplayback",
      common: { expire: "9999999999", ei: "legacy" },
      formats: [
        {
          type: "audio/webm",
          bitrate: "128000",
          d: { itag: "251", clen: "1234" },
        },
      ],
    });
    const url = new URL(expanded[0].url);
    expect(url.searchParams.get("ei")).toBe("legacy");
    expect(url.searchParams.get("itag")).toBe("251");
    expect(expanded[0].clen).toBe("1234");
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

describe("streams-v3 validateSubmission hardening", () => {
  const now = 1_700_000_000;
  const basePayload = {
    id: "dQw4w9WgXcQ",
    title: "Test Track",
    author: "Test Artist - Topic",
    authorId: "UC1234567890123456789012",
    lengthSeconds: 212,
    proxy: "https://invidious.f5.si",
    expiresAt: now + 3600,
    stub: {
      base: "https://rr1---sn-abc.googlevideo.com/videoplayback",
      common: { expire: String(now + 4200) },
      formats: [{ type: "audio/webm", bitrate: "128000", d: { itag: "251" } }],
    },
    genre: "Music",
    viewCount: 123456,
    likeCount: 7890,
    published: 1600000000,
    authorVerified: true,
    aiMade: false,
  };

  test("accepts valid googlevideo stub and preserves v3 metadata", () => {
    const res = validateSubmission(basePayload, now);
    expect(res).not.toBeNull();
    expect(res!.genre).toBe("Music");
    expect(res!.viewCount).toBe(123456);
    expect(res!.likeCount).toBe(7890);
    expect(res!.published).toBe(1600000000);
    expect(res!.authorVerified).toBe(true);
    expect(res!.aiMade).toBe(false);
    expect(res!.proxy).toBe("https://invidious.f5.si");
  });

  test("accepts stub.base matching proxy hostname", () => {
    const res = validateSubmission(
      {
        ...basePayload,
        stub: {
          ...basePayload.stub,
          base: "https://invidious.f5.si/videoplayback",
        },
      },
      now,
    );
    expect(res).not.toBeNull();
  });

  test("accepts string-encoded common and d in stub", () => {
    const res = validateSubmission(
      {
        ...basePayload,
        stub: {
          base: basePayload.stub.base,
          common: `expire=${now + 4200}`,
          formats: [{ type: "audio/webm", bitrate: "128000", d: "itag=251" }],
        },
      },
      now,
    );
    expect(res).not.toBeNull();
    expect(res!.stub.common).toBe(`expire=${now + 4200}`);
    expect(res!.stub.formats[0].d).toBe("itag=251");
  });

  test("rejects non-11-char IDs, disallowed proxies, and disallowed stub.base", () => {
    expect(validateSubmission({ ...basePayload, id: "short" }, now)).toBeNull();
    expect(
      validateSubmission({ ...basePayload, id: "nd:12345678" }, now),
    ).toBeNull();
    expect(
      validateSubmission(
        { ...basePayload, proxy: "https://evil.example" },
        now,
      ),
    ).toBeNull();
    expect(
      validateSubmission(
        {
          ...basePayload,
          stub: {
            ...basePayload.stub,
            base: "https://evil.example/videoplayback",
          },
        },
        now,
      ),
    ).toBeNull();
  });
});
