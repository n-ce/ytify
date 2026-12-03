import { Config, Context } from "@netlify/edge-functions";

const STREAM_AUTH_SALT = "ytify-client-salt-2026";

/**
 * Validates that the request was issued by the authentic ytify frontend.
 * Evaluates the HMAC-SHA256 signature against a 30-second rolling time window.
 */
async function verifyClientSignature(
  id: string,
  sig: string | null,
  timeStr: string | null,
): Promise<boolean> {
  if (!sig || !timeStr) return false;
  const clientTime = parseInt(timeStr, 10);
  if (!Number.isFinite(clientTime)) return false;

  const nowWindow = Math.floor(Date.now() / 30000);
  // Allow ±1 rolling 30s window (60s total validity) to absorb network latency & clock drift
  if (Math.abs(nowWindow - clientTime) > 1) return false;

  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(STREAM_AUTH_SALT),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuffer = await crypto.subtle.sign(
      "HMAC",
      key,
      enc.encode(`${id}:${clientTime}`),
    );
    const expectedSig = Array.from(new Uint8Array(sigBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    return sig === expectedSig;
  } catch {
    return false;
  }
}

export default async (request: Request, context: Context) => {
  const { prefix, slug } = context.params;

  // Pass through reserved SPA routes to SPA
  const RESERVED_ROUTES = [
    "album",
    "artist",
    "channel",
    "playlist",
    "api",
    "assets",
    "s", // Legacy /s/:id straight to SPA
  ];

  if (!prefix || !slug || RESERVED_ROUTES.includes(prefix)) {
    return context.next();
  }

  // Strict split YouTube ID validation (1-char prefix + 10-char slug, valid base64url charset)
  if (prefix.length !== 1 || slug.length !== 10) {
    return context.next();
  }

  const id = prefix + slug;
  if (!/^[a-zA-Z0-9_-]{11}$/.test(id)) {
    return context.next();
  }

  const accept = request.headers.get("accept") || "";
  const isJson = accept.includes("application/json");

  // Non-JSON requests (preview bots, browser navigation, shared links)
  // do NOT call RapidAPI. Serve static HTML with OG tags from the ID alone.
  if (!isJson) {
    const origin = new URL(request.url).origin;
    const canonicalUrl = `${origin}/${prefix}/${slug}`;

    return new Response(
      `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta property="og:title" content="ytify">
  <meta property="og:description" content="Listen on ytify">
  <meta property="og:image" content="https://i.ytimg.com/vi_webp/${id}/mqdefault.webp">
  <meta property="og:type" content="music.song">
  <meta property="og:url" content="${canonicalUrl}">
  <title>ytify</title>
  <script>location.replace('/?s=${id}')</script>
</head>
<body>Redirecting...</body>
</html>`,
      {
        headers: {
          "content-type": "text/html",
          "Cache-Control": "public, s-maxage=604800, immutable",
          "Netlify-CDN-Cache-Control": "public, s-maxage=604800, immutable",
        },
      },
    );
  }

  // 🛡️ Lock 1: Reject cross-site embeds, foreign scrapers, and hotlinking
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin") {
    return new Response(
      JSON.stringify({
        error: "Access denied: cross-origin requests forbidden",
      }),
      {
        status: 403,
        headers: {
          "content-type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  // 🛡️ Lock 2: Cryptographic client handshake verification
  const clientSig = request.headers.get("x-ytify-sig");
  const clientTime = request.headers.get("x-ytify-time");
  const isAuthorized = await verifyClientSignature(id, clientSig, clientTime);

  if (!isAuthorized) {
    return new Response(
      JSON.stringify({
        error:
          "Unauthorized: direct stream API access is restricted to the ytify client",
        retryable: false,
      }),
      {
        status: 401,
        headers: {
          "content-type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  // Multi-key pool configuration
  const rawKeys = Netlify.env.get("rkeys") || "";
  const allKeys = rawKeys
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  if (!allKeys.length) {
    return new Response(JSON.stringify({ error: "No API keys configured" }), {
      status: 500,
      headers: {
        "content-type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }

  try {
    const cgeo = context.geo?.country?.code;
    const queryParams = new URLSearchParams({ id });
    if (cgeo) {
      queryParams.set("cgeo", cgeo);
    }
    const fetchUrl = `https://yt-api.p.rapidapi.com/dl?${queryParams.toString()}`;

    let res: Response | null = null;
    let rawResponseText = "";

    // Stateless key rotation: Try key 1 -> on 429 automatically try next key in pool
    for (let i = 0; i < allKeys.length; i++) {
      try {
        res = await fetch(fetchUrl, {
          headers: {
            "X-RapidAPI-Key": allKeys[i],
            "X-RapidAPI-Host": "yt-api.p.rapidapi.com",
          },
        });

        rawResponseText = await res.text();

        if (res.status === 429 && i < allKeys.length - 1) {
          console.warn(
            `RapidAPI key ${i} returned 429, switching to key ${i + 1}`,
          );
          continue;
        }

        break;
      } catch (err) {
        console.error(`RapidAPI fetch error on key ${i}:`, err);
        if (i === allKeys.length - 1) throw err;
      }
    }

    if (!res || !res.ok) {
      if (res?.status === 429) {
        return new Response(
          JSON.stringify({
            error: "Quota exhausted, retry later",
            retryable: true,
          }),
          {
            status: 503,
            headers: {
              "content-type": "application/json",
              "Retry-After": "60",
              "Cache-Control": "no-store",
            },
          },
        );
      }
      throw new Error(`RapidAPI HTTP Error: ${res?.status ?? 500}`);
    }

    let data: any;
    try {
      data = JSON.parse(rawResponseText);
    } catch {
      throw new Error("Received malformed JSON data payload from source API.");
    }

    // Upstream extraction / timeout handling
    const bodyCode = data?.code;
    const isExtractionInProgress =
      bodyCode === 102 || bodyCode === "102" || res.status === 102;
    const isTimeout =
      bodyCode === 504 || bodyCode === "504" || res.status === 504;

    if (isExtractionInProgress || isTimeout) {
      const retryAfter = isExtractionInProgress ? "8" : "3";
      console.warn(
        `[RAPIDAPI RETRYABLE] Code ${bodyCode ?? res.status} for ID ${id}. Upstream extraction in progress/timeout.`,
      );
      return new Response(
        JSON.stringify({
          error: isExtractionInProgress
            ? "Upstream source extraction in progress"
            : "Upstream source timeout - extraction in progress",
          retryable: true,
        }),
        {
          status: 504,
          headers: {
            "content-type": "application/json",
            "Retry-After": retryAfter,
            "Cache-Control": "no-store",
          },
        },
      );
    }

    const errorMsg = typeof data?.error === "string" ? data.error : "";

    // Region restriction (P-RNA): Return 403 with region info so clients know it's not a dead video
    const isRegionBlocked =
      /P-RNA/i.test(errorMsg) ||
      /not available in your country/i.test(errorMsg) ||
      /region/i.test(errorMsg) ||
      /blocked in your country/i.test(errorMsg) ||
      data?.code === "P-RNA";

    if (isRegionBlocked) {
      return new Response(
        JSON.stringify({
          error: errorMsg || "Video not available in your region",
          retryable: false,
          regionBlocked: true,
          country: cgeo || undefined,
        }),
        {
          status: 403,
          headers: {
            "content-type": "application/json",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    // Terminal errors: age-restricted, removed, private
    const isTerminal =
      data?.ageRestricted === true ||
      /private video/i.test(errorMsg) ||
      /video has been removed/i.test(errorMsg) ||
      /not available for download/i.test(errorMsg) ||
      /^(This video is )?unavailable$/i.test(errorMsg.trim()) ||
      /^Video unavailable/i.test(errorMsg.trim());

    if (isTerminal) {
      return new Response(
        JSON.stringify({
          error: errorMsg || "Video unavailable",
          retryable: false,
        }),
        {
          status: 404,
          headers: {
            "content-type": "application/json",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    // Missing adaptive formats
    if (!data || !data.adaptiveFormats) {
      console.warn(
        `[RAPIDAPI RETRYABLE] No adaptiveFormats for ID ${id}. Response: ${rawResponseText.slice(0, 200)}`,
      );
      return new Response(
        JSON.stringify({
          error: "Video formats not ready",
          retryable: true,
        }),
        {
          status: 504,
          headers: {
            "content-type": "application/json",
            "Retry-After": "5",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    // Clamp edge cache expiration to [60, 21600] seconds
    const parsedExpire = parseInt(String(data?.expiresInSeconds || ""), 10);
    const expireSeconds = Number.isFinite(parsedExpire)
      ? Math.max(60, Math.min(parsedExpire, 21600))
      : 21600;

    return new Response(
      JSON.stringify({
        title: data?.title || "Unknown Title",
        author: data?.channelTitle || "Unknown Author",
        authorId: data?.authorId || data?.channelId || "",
        lengthSeconds: parseInt(data?.lengthSeconds || "0", 10),
        adaptiveFormats: data?.adaptiveFormats
          ? data.adaptiveFormats.map((f: any) => ({
              ...f,
              type: f.mimeType,
              bitrate: f.bitrate?.toString() || "",
              clen: f.contentLength,
              url: f.url + "&fallback",
            }))
          : [],
        recommendedVideos: [],
        captions: [],
        liveNow: data?.isLiveContent || false,
      }),
      {
        headers: {
          "content-type": "application/json",
          "Cache-Control": `public, s-maxage=${expireSeconds}`,
          "Netlify-CDN-Cache-Control": `public, s-maxage=${expireSeconds}`,
        },
      },
    );
  } catch (err) {
    console.error("Stream Edge Function failed:", err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: {
        "content-type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }
};

export const config: Config = {
  path: "/:prefix/:slug",
  cache: "manual",
};
