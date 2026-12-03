import { describe, expect, test, beforeEach, afterEach } from "bun:test";

let fetchCalls: Array<{ url: string; options?: any }> = [];
let mockFetchHandler: (url: string, options?: any) => Promise<Response>;

// Configure Netlify env global
(globalThis as any).Netlify = {
  env: {
    get: (key: string) => {
      if (key === "rkeys") return "key-alpha,key-beta";
      return "";
    },
  },
};

const realFetch = globalThis.fetch;
const realDateNow = Date.now;

const handler = (await import("../netlify/edge-functions/stream.ts")).default;

async function generateTestSignature(id: string, timeWindow?: number) {
  const t = timeWindow ?? Math.floor(Date.now() / 30000);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode("ytify-client-salt-2026"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(`${id}:${t}`),
  );
  const sig = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { sig, t: t.toString() };
}

function createMockContext(
  overrides: {
    ip?: string;
    prefix?: string;
    slug?: string;
    geo?: { country?: { code?: string } };
  } = {},
) {
  return {
    ip: overrides.ip ?? "203.0.113.10",
    params: {
      prefix: overrides.prefix ?? "a",
      slug: overrides.slug ?? "1234567890",
    },
    geo: overrides.geo ?? { country: { code: "US" } },
    next: () => new Response("SPA fallback", { status: 200 }),
  };
}

describe("lean stateless stream edge function", () => {
  beforeEach(() => {
    fetchCalls = [];
    Date.now = realDateNow;

    mockFetchHandler = async (_url: string, _options?: any) => {
      return new Response(
        JSON.stringify({
          title: "Test Song",
          channelTitle: "Test Channel",
          lengthSeconds: "240",
          expiresInSeconds: "21600",
          adaptiveFormats: [
            {
              mimeType: "audio/mp4",
              bitrate: 128000,
              contentLength: "4000000",
              url: "https://example.com/stream.mp4",
            },
          ],
        }),
        {
          status: 200,
          headers: {
            "x-ratelimit-requests-remaining": "495",
            "x-ratelimit-requests-reset": "3600",
          },
        },
      );
    };

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      fetchCalls.push({ url, options: init });
      return mockFetchHandler(url, init);
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    Date.now = realDateNow;
  });

  test("1. Authorized ytify client request returns JSON 200 with audio streams", async () => {
    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "sec-fetch-site": "same-origin",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const context = createMockContext({ geo: { country: { code: "US" } } });

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(200);
    expect(fetchCalls.length).toBe(1);
    expect(fetchCalls[0].url).toContain(
      "https://yt-api.p.rapidapi.com/dl?id=a1234567890&cgeo=US",
    );
    expect(response.headers.get("Cache-Control")).toBe(
      "public, s-maxage=21600",
    );

    const data = await response.json();
    expect(data.title).toBe("Test Song");
    expect(data.adaptiveFormats.length).toBe(1);
  });

  test("2. Scraper without x-ytify-sig gets 401 Unauthorized immediately without calling RapidAPI", async () => {
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
      },
    });
    const context = createMockContext();

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(401);
    expect(fetchCalls.length).toBe(0); // RapidAPI NEVER touched!
    const body = await response.json();
    expect(body.error).toContain("Unauthorized");
  });

  test("3. Scraper with forged or expired signature gets 401 Unauthorized", async () => {
    const expiredTime = Math.floor(Date.now() / 30000) - 10; // 5 minutes old
    const { sig, t } = await generateTestSignature("a1234567890", expiredTime);

    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const context = createMockContext();

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(401);
    expect(fetchCalls.length).toBe(0);
  });

  test("4. Cross-site embed or hotlink (sec-fetch-site: cross-site) gets 403 Forbidden", async () => {
    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "sec-fetch-site": "cross-site",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const context = createMockContext();

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(403);
    expect(fetchCalls.length).toBe(0);
  });

  test("5. Non-JSON request (crawler, preview bot) serves static OG HTML without RapidAPI", async () => {
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "text/html",
      },
    });
    const context = createMockContext();

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(200);
    expect(fetchCalls.length).toBe(0);
    const html = await response.text();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<meta property="og:title" content="ytify">');
  });

  test("6. Stateless key rotation on 429: tries next key in pool", async () => {
    let key1Tried = false;
    mockFetchHandler = async (_url, options) => {
      const apiKey = options?.headers?.["X-RapidAPI-Key"];
      if (apiKey === "key-alpha") {
        key1Tried = true;
        return new Response("Too Many Requests", { status: 429 });
      }
      return new Response(
        JSON.stringify({
          title: "Fallback Key Song",
          adaptiveFormats: [
            { mimeType: "audio/mp4", url: "https://example.com/ok.mp4" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const context = createMockContext();

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(key1Tried).toBe(true);
    expect(fetchCalls.length).toBe(2);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.title).toBe("Fallback Key Song");
  });

  test("7. All keys return 429 returns 503 with Retry-After: 60", async () => {
    mockFetchHandler = async () =>
      new Response("Rate limited", { status: 429 });

    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const context = createMockContext();

    const response = await handler(request, context as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("8. RapidAPI body code 102 returns 504 with Retry-After: 8", async () => {
    mockFetchHandler = async () =>
      new Response(JSON.stringify({ status: "fail", code: 102 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const response = await handler(request, createMockContext() as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(504);
    expect(response.headers.get("Retry-After")).toBe("8");
  });

  test("9. RapidAPI region block (P-RNA) returns 403 with regionBlocked: true", async () => {
    mockFetchHandler = async () =>
      new Response(
        JSON.stringify({ error: "Not Available for Download [P-RNA]" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );

    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const response = await handler(
      request,
      createMockContext({ geo: { country: { code: "JP" } } }) as any,
    );
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    const body = await response.json();
    expect(body.regionBlocked).toBe(true);
    expect(body.country).toBe("JP");
  });

  test("10. RapidAPI missing adaptiveFormats returns 504 with Retry-After: 5 and no-store", async () => {
    mockFetchHandler = async () =>
      new Response(
        JSON.stringify({ status: "ok", title: "Formats not ready" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );

    const { sig, t } = await generateTestSignature("a1234567890");
    const request = new Request("https://ytify.app/a/1234567890", {
      headers: {
        Accept: "application/json",
        "x-ytify-sig": sig,
        "x-ytify-time": t,
      },
    });
    const response = await handler(request, createMockContext() as any);
    expect(response).toBeDefined();
    if (!response) throw new Error("Expected response");

    expect(response.status).toBe(504);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
