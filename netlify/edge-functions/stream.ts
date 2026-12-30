import type { Config, Context } from "@netlify/edge-functions";
import { getStore } from "@netlify/blobs";

const COMMUNITY_STORE_NAME = "community-listening";
const CREDITS_KEY = "credits-v1";
const TOKEN_HEX_RE = /^[0-9a-f]{48}$/;
const DISCOVER_RELATED_URL = "https://di.scover.workers.dev/related";
const DISCOVER_ORIGIN = "https://ytify.pp.ua";
const RELATED_TIMEOUT_MS = 1500;

interface DiscoverRelatedItem {
  id: string;
  title?: string;
  author?: string;
  authorId?: string;
  lengthSeconds?: number;
}

/**
 * Fetch 1-hop related streams from Cloudflare D1 (discover worker) to populate
 * `recommendedVideos` when serving from the RapidAPI fallback (which omits them).
 * Fail-open with a short timeout so fallback playback is never delayed or broken.
 */
async function fetchRelatedVideos(id: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELATED_TIMEOUT_MS);
  try {
    const res = await fetch(
      `${DISCOVER_RELATED_URL}?id=${encodeURIComponent(id)}&limit=15`,
      {
        headers: {
          Accept: "application/json",
          Origin: DISCOVER_ORIGIN,
        },
        signal: controller.signal,
      },
    );
    if (!res.ok) return [];
    const payload = (await res.json()) as { items?: DiscoverRelatedItem[] };
    return (payload.items || [])
      .filter((item) => Boolean(item?.id && item?.title))
      .map((item) => ({
        videoId: item.id,
        title: item.title || "",
        author: item.author || "",
        authorId: item.authorId || "",
        authorUrl: item.authorId ? `/channel/${item.authorId}` : "",
        lengthSeconds: Math.max(0, Math.floor(Number(item.lengthSeconds) || 0)),
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

interface KeyState {
  remaining: number;
  resetsat: number;
}

interface RapidAPIState {
  keys: KeyState[];
}

const notFound = () =>
  new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Verify that the caller supplied a known ytify community contributor token
 * present in `community-listening` -> `credits-v1` with credits > 0.
 */
async function verifyCommunityToken(token: string): Promise<{
  contributorId: string;
  creditsMap: Record<string, number>;
} | null> {
  if (!TOKEN_HEX_RE.test(token)) return null;
  try {
    const communityStore = getStore({
      name: COMMUNITY_STORE_NAME,
      consistency: "eventual",
    });
    const creditsMap = (await communityStore.get(CREDITS_KEY, {
      type: "json",
    })) as Record<string, number> | null;
    if (!creditsMap) return null;
    const contributorId = (await sha256Hex(token)).slice(0, 24);
    if ((creditsMap[contributorId] || 0) <= 0) return null;
    return { contributorId, creditsMap };
  } catch {
    return null;
  }
}

async function decrementCommunityCredit(
  contributorId: string,
  creditsMap: Record<string, number>,
  context?: Context,
): Promise<void> {
  creditsMap[contributorId] = Math.max(0, (creditsMap[contributorId] || 0) - 1);
  try {
    const communityStore = getStore({
      name: COMMUNITY_STORE_NAME,
      consistency: "eventual",
    });
    const writePromise = communityStore.setJSON(CREDITS_KEY, creditsMap);
    if (context?.waitUntil) {
      context.waitUntil(writePromise);
    } else {
      await writePromise;
    }
  } catch (e) {
    console.error("Failed to decrement community credit:", e);
  }
}

async function getRapidAPIState(): Promise<RapidAPIState> {
  const store = getStore("rapidapi");
  try {
    const state = (await store.get("data", {
      type: "json",
    })) as RapidAPIState | null;
    return { keys: Array.isArray(state?.keys) ? state.keys : [] };
  } catch {
    return { keys: [] };
  }
}

function selectBestKey(
  state: RapidAPIState,
  allKeys: string[],
): { key: string; index: number } {
  const now = Date.now();
  const available = allKeys.map((k, idx) => {
    const entry = state.keys[idx];
    if (!entry) return { key: k, index: idx, remaining: 500, resetsat: 0 };
    if (entry.resetsat > 0 && now > entry.resetsat) {
      return { key: k, index: idx, remaining: 500, resetsat: 0 };
    }
    return {
      key: k,
      index: idx,
      remaining: entry.remaining ?? 500,
      resetsat: entry.resetsat ?? 0,
    };
  });

  available.sort((a, b) => {
    const aBlocked = a.resetsat > now || a.remaining <= 0;
    const bBlocked = b.resetsat > now || b.remaining <= 0;
    if (aBlocked !== bBlocked) return aBlocked ? 1 : -1;
    return b.remaining - a.remaining || a.resetsat - b.resetsat;
  });

  return { key: available[0].key, index: available[0].index };
}

async function updateRapidAPIState(
  state: RapidAPIState,
  index: number,
  remaining: number | null,
  resetsat: number | null,
  context?: Context,
): Promise<void> {
  while (state.keys.length <= index) {
    state.keys.push({ remaining: 500, resetsat: 0 });
  }
  const current = state.keys[index] || { remaining: 500, resetsat: 0 };
  state.keys[index] = {
    remaining: remaining !== null ? remaining : current.remaining,
    resetsat: resetsat !== null ? resetsat : current.resetsat,
  };

  try {
    const writePromise = getStore("rapidapi").setJSON("data", state);
    if (context?.waitUntil) {
      context.waitUntil(writePromise);
    } else {
      await writePromise;
    }
  } catch (e) {
    console.error("Failed to update RapidAPI state:", e);
  }
}

export default async (request: Request, context: Context) => {
  const { id } = context.params;
  if (!id || id.length !== 11) return notFound();

  const accept = request.headers.get("accept") || "";
  if (!accept.includes("application/json")) {
    return new Response(
      `<!doctype html><html lang="en"><head><script>location.replace('/?s=${id}')</script></head><body>Redirecting...</body></html>`,
      {
        headers: {
          "content-type": "text/html",
          Vary: "Accept",
        },
      },
    );
  }

  // Solely gate fallback access on a valid ytify community token.
  const token =
    request.headers.get("x-community-token")?.trim().toLowerCase() || "";
  const verified = await verifyCommunityToken(token);
  if (!verified) return notFound();

  const cgeo = context.geo?.country?.code || "IN";
  const allKeys = (Netlify.env.get("rkeys") || "")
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

  const state = await getRapidAPIState();
  const { key: selectedKey, index: selectedIndex } = selectBestKey(
    state,
    allKeys,
  );

  try {
    const relatedPromise = fetchRelatedVideos(id);
    const res = await fetch(
      `https://yt-api.p.rapidapi.com/dl?id=${id}&cgeo=${cgeo}`,
      {
        headers: {
          "X-RapidAPI-Key": selectedKey,
          "X-RapidAPI-Host": "yt-api.p.rapidapi.com",
        },
      },
    );

    const rawRemaining = res.headers.get("x-ratelimit-requests-remaining");
    const rawReset = res.headers.get("x-ratelimit-requests-reset");
    const remainingParsed =
      rawRemaining !== null ? parseInt(rawRemaining, 10) : null;
    const resetSecParsed = rawReset !== null ? parseInt(rawReset, 10) : null;
    const resetTimestamp =
      resetSecParsed !== null && resetSecParsed > 0
        ? Date.now() + resetSecParsed * 1000
        : res.status === 429
          ? Date.now() + 60_000
          : null;

    if (res.status === 102 || res.status === 504) {
      return new Response(
        JSON.stringify({
          error: "Upstream source timeout - extraction in progress",
          retryable: true,
        }),
        {
          status: 504,
          headers: {
            "content-type": "application/json",
            "Retry-After": "3",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    const rawText = await res.text();
    const validRemaining =
      remainingParsed !== null && !Number.isNaN(remainingParsed)
        ? remainingParsed
        : null;

    if (!res.ok) {
      console.error(
        `[RAPIDAPI ERROR] Key Index: ${selectedIndex}, Status: ${res.status}.`,
      );
      await updateRapidAPIState(
        state,
        selectedIndex,
        res.status === 429 ? 0 : validRemaining,
        resetTimestamp,
        context,
      );
      throw new Error(`RapidAPI HTTP Error: ${res.status}`);
    }

    await updateRapidAPIState(
      state,
      selectedIndex,
      validRemaining,
      resetTimestamp,
      context,
    );

    const data = JSON.parse(rawText);
    const hasFormats =
      Array.isArray(data?.adaptiveFormats) && data.adaptiveFormats.length > 0;
    if (hasFormats) {
      await decrementCommunityCredit(
        verified.contributorId,
        verified.creditsMap,
        context,
      );
    }

    const recommendedVideos = await relatedPromise;

    return new Response(
      JSON.stringify({
        title: data?.title || "Unknown Title",
        author: data?.channelTitle || "Unknown Author",
        authorId: data?.authorId || data?.channelId || "",
        lengthSeconds: parseInt(data?.lengthSeconds || "0", 10),
        adaptiveFormats: hasFormats
          ? data.adaptiveFormats.map((f: any) => ({
              ...f,
              type: f.mimeType,
              bitrate: f.bitrate?.toString() || "",
              clen: f.contentLength,
              url: f.url + "&fallback",
            }))
          : [],
        recommendedVideos,
        captions: [],
        liveNow: data?.isLiveContent || false,
      }),
      {
        headers: {
          "content-type": "application/json",
          "Cache-Control": "private, no-store",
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
  path: "/s/:id",
};
