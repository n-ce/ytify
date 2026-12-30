import getAlbum from "./getAlbum.js";
import getArtist from "./getArtist.js";
import getCatalog from "./getCatalog.js";
import getChannel from "./getChannel.js";
import getFeatured from "./getFeatured.js";
import getPlaylist from "./getPlaylist.js";
import getSearch from "./getSearch.js";
import getSearchSuggestions from "./getSearchSuggestions.js";
import getSimilarSuggestions from "./getSimilarSuggestions.js";
import getSubFeed from "./getSubFeed.js";
// import getSongData from "./getSongData.js";
import type {
  DurableObjectNamespace,
  ExecutionContext,
} from "@cloudflare/workers-types";

export { UserSyncDO } from "./UserSyncDO.ts";

export interface Env {
  USER_SYNC_DO?: DurableObjectNamespace;
  INTERNAL_TOKEN?: string;
  CATALOG_BASE_URL?: string;
  LB_TOKEN?: string;
}

const ALLOWED_ORIGINS = [
  "https://ytify.pp.ua",
  "https://ytify.netlify.app",
  "https://ytify-zeta.vercel.app",
  "http://localhost:3000",
  "http://localhost:5173",
];

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== "undefined" && (caches as any).default
      ? (caches as any).default
      : null;
  } catch {
    return null;
  }
}

function jsonCachedResponse(
  data: unknown,
  corsHeaders: Record<string, string>,
  cacheControl: string,
  request?: Request,
  ctx?: ExecutionContext,
): Response {
  const response = new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": cacheControl,
    },
  });

  const edgeCache = getEdgeCache();
  if (edgeCache && request && ctx?.waitUntil && request.method === "GET") {
    ctx.waitUntil(edgeCache.put(request, response.clone()));
  }
  return response;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const isAllowedOrigin = Boolean(origin && ALLOWED_ORIGINS.includes(origin));
    const referer = request.headers.get("Referer");
    const isAllowedReferer = Boolean(
      referer && ALLOWED_ORIGINS.some((o) => referer.startsWith(o)),
    );
    const isSameOriginAllowed = !origin && ALLOWED_ORIGINS.includes(url.origin);
    const allowedOrigin = isAllowedOrigin ? origin! : "https://ytify.pp.ua";

    const corsHeaders: Record<string, string> = {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, Authorization, x-ytify-token",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const path = url.pathname.replace(/^\/api\//, "").replace(/^\/+/, "");
    const searchParams = url.searchParams;

    // Require an allowed Origin/Referer (or same-origin allowed host) for search routes
    if (
      (path === "search" ||
        path === "search-albums" ||
        path === "music-search-suggestions" ||
        path === "search-suggestions") &&
      !isAllowedOrigin &&
      !isAllowedReferer &&
      !isSameOriginAllowed
    ) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Edge cache lookup for public GET queries
    const edgeCache = getEdgeCache();
    if (
      edgeCache &&
      request.method === "GET" &&
      !path.startsWith("sync") &&
      !path.startsWith("v2/sync") &&
      !path.startsWith("library") &&
      path !== "syncHash" &&
      path !== "hash"
    ) {
      try {
        const cached = await edgeCache.match(request);
        if (cached) {
          const headers = new Headers(cached.headers);
          headers.set("Access-Control-Allow-Origin", allowedOrigin);
          headers.set("CF-Cache-Status", "HIT");
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers,
          });
        }
      } catch (err) {
        console.warn("[edge-cache] match failed:", err);
      }
    }

    // --- Sync Hash Route (Stateless SHA-256) ---
    if (path === "syncHash" || path === "hash") {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { ...corsHeaders, "Content-Type": "text/plain" },
        });
      }

      const body = (await request.json().catch(() => ({}))) as {
        email?: string;
        password?: string;
      };

      const { email, password } = body;
      if (!email || !password) {
        return new Response("Missing email or password", {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "text/plain" },
        });
      }

      const trimmedEmail = typeof email === "string" ? email.trim() : "";
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(trimmedEmail)) {
        return new Response("Email is not valid", {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "text/plain" },
        });
      }

      const normalizedEmail = trimmedEmail.toLowerCase();
      const combinedString = `${normalizedEmail}|${password}`;
      const msgBuffer = new TextEncoder().encode(combinedString);
      const hashBuffer = await crypto.subtle.digest("SHA-256", msgBuffer);
      const hashedPassword = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      return new Response(hashedPassword, {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "text/plain" },
      });
    }

    // --- Durable Object Sync v2 Route (header-authenticated, single round-trip) ---
    if (path === "v2/sync") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
          status: 405,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!env.USER_SYNC_DO) {
        return new Response(
          JSON.stringify({ error: "USER_SYNC_DO binding not configured." }),
          {
            status: 503,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }

      const authHeader = request.headers.get("Authorization") || "";
      const bearer = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
      const userHash = (
        bearer ||
        request.headers.get("x-ytify-token")?.trim() ||
        ""
      ).toLowerCase();

      if (!/^[a-f0-9]{64}$/.test(userHash)) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const doId = env.USER_SYNC_DO.idFromName(userHash);
      const stub = env.USER_SYNC_DO.get(doId);

      try {
        const doResponse = (await stub.fetch(request as any)) as any;
        const responseHeaders = new Headers(doResponse.headers);
        for (const [key, value] of Object.entries(corsHeaders)) {
          responseHeaders.set(key, value);
        }
        responseHeaders.set("Cache-Control", "no-store");
        return new Response(doResponse.body, {
          status: doResponse.status,
          headers: responseHeaders,
        });
      } catch (err: any) {
        console.error("[userSync] v2 DO fetch failed:", err);
        const errMsg = err?.message || "Sync service error";
        const isQuota =
          errMsg.toLowerCase().includes("quota") ||
          errMsg.toLowerCase().includes("limit");
        return new Response(
          JSON.stringify({
            error: isQuota
              ? "Sync storage quota reached"
              : "Sync service temporarily unavailable",
            details: errMsg,
          }),
          {
            status: isQuota ? 429 : 503,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
    }

    // --- Legacy Durable Object Sync & Library Routes (backed by entries table) ---
    const syncMatch = path.match(
      /^(sync|library)\/([a-fA-F0-9]{64}|[a-zA-Z0-9_-]+)/,
    );
    if (syncMatch) {
      if (!env.USER_SYNC_DO) {
        return new Response(
          JSON.stringify({ error: "USER_SYNC_DO binding not configured." }),
          {
            status: 503,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }

      const userHash = syncMatch[2].toLowerCase();
      const doId = env.USER_SYNC_DO.idFromName(userHash);
      const stub = env.USER_SYNC_DO.get(doId);

      try {
        const doResponse = (await stub.fetch(request as any)) as any;
        const responseHeaders = new Headers(doResponse.headers);
        for (const [key, value] of Object.entries(corsHeaders)) {
          responseHeaders.set(key, value);
        }
        return new Response(doResponse.body, {
          status: doResponse.status,
          headers: responseHeaders,
        });
      } catch (err: any) {
        console.error("[userSync] DO fetch failed:", err);
        const errMsg = err?.message || "Sync service error";
        const isQuota =
          errMsg.toLowerCase().includes("quota") ||
          errMsg.toLowerCase().includes("limit");
        return new Response(
          JSON.stringify({
            error: isQuota
              ? "Sync storage quota reached"
              : "Sync service temporarily unavailable",
            details: errMsg,
          }),
          {
            status: isQuota ? 429 : 503,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
    }

    // --- Featured endpoint (artist "Featured on" shelf) ---
    if (path === "featured") {
      try {
        const artistIds = (searchParams.get("artistIds") || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const limit = Math.min(
          parseInt(searchParams.get("limit") || "20", 10) || 20,
          30,
        );
        const result = await getFeatured(artistIds, limit);
        return jsonCachedResponse(
          result,
          corsHeaders,
          "public, max-age=3600, s-maxage=3600, stale-while-revalidate=1800",
          request,
          ctx,
        );
      } catch (error: any) {
        console.error(`Error processing path ${path}:`, error);
        return new Response(
          JSON.stringify({
            error: error.message || "Internal Server Error",
          }),
          {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
    }

    try {
      let data: unknown;

      switch (path) {
        case "album": {
          const id = searchParams.get("id");
          if (!id) throw new Error("Missing id parameter");
          data = await getAlbum(id);
          break;
        }
        case "artist": {
          const id = searchParams.get("id");
          if (!id) throw new Error("Missing id parameter");
          data = await getArtist(id);
          break;
        }
        case "catalog": {
          if (request.method !== "POST") {
            return new Response(
              JSON.stringify({ error: "Method Not Allowed" }),
              {
                status: 405,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              },
            );
          }
          const body = (await request.json().catch(() => null)) as any;
          const raw = Array.isArray(body) ? body : body?.ids;
          if (!Array.isArray(raw) || raw.length === 0) {
            return new Response(
              JSON.stringify({ error: "Missing ids array" }),
              {
                status: 400,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              },
            );
          }
          data = await getCatalog(raw, env);
          break;
        }
        case "channel": {
          const id = searchParams.get("id");
          if (!id) throw new Error("Missing id parameter");
          data = await getChannel(id);
          break;
        }
        case "featured": {
          const artistIds = (searchParams.get("artistIds") || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const limit = Math.min(
            parseInt(searchParams.get("limit") || "20", 10) || 20,
            30,
          );
          data = await getFeatured(artistIds, limit);
          break;
        }
        case "songdata": {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            },
          });
        }
        case "playlist": {
          const id = searchParams.get("id");
          const all = searchParams.get("all") === "true";
          if (!id) throw new Error("Missing id parameter");
          data = await getPlaylist(id, all);
          break;
        }
        case "search": {
          const q = searchParams.get("q");
          const f = searchParams.get("f");

          if (f !== "album") {
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: {
                ...corsHeaders,
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            });
          }

          if (!q) throw new Error("Missing q parameter");
          data = await getSearch({ q, f: "album" });
          break;
        }
        case "search-albums": {
          const q = searchParams.get("q");
          if (!q) throw new Error("Missing q parameter");
          data = await getSearch({ q, f: "album" });
          break;
        }
        case "music-search-suggestions":
        case "search-suggestions": {
          const q = searchParams.get("q");
          const music = searchParams.get("music") === "true";
          if (!q) throw new Error("Missing q parameter");
          data = await getSearchSuggestions({ q, music });
          break;
        }
        case "similar": {
          const title = searchParams.get("title");
          const artist = searchParams.get("artist");
          const limit = searchParams.get("limit");
          if (!title || !artist)
            throw new Error("Missing title or artist parameter");
          data = await getSimilarSuggestions({
            title,
            artist,
            limit: limit || undefined,
            token: env?.LB_TOKEN,
          });
          break;
        }
        case "subfeed": {
          const id = searchParams.get("id");
          if (!id || !id.trim()) {
            data = [];
          } else {
            const channelIds = id
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            data = channelIds.length ? await getSubFeed(channelIds) : [];
          }
          break;
        }
        default:
          return new Response(JSON.stringify({ error: "Not Found" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
      }

      return jsonCachedResponse(
        data,
        corsHeaders,
        path === "search" ||
          path === "search-albums" ||
          path === "music-search-suggestions" ||
          path === "search-suggestions"
          ? "public, max-age=3600, s-maxage=3600, stale-while-revalidate=1800"
          : "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400",
        request,
        ctx,
      );
    } catch (error: any) {
      console.error(`Error processing path ${path}:`, {
        message: error?.message,
        status: error?.status_code,
        info: error?.info,
        stack: error?.stack,
      });
      return new Response(
        JSON.stringify({
          error: error.message || "Internal Server Error",
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }
  },
};
