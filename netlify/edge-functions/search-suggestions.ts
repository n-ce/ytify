import { Context, Config } from "@netlify/edge-functions";

/**
 * Safely parse JSON, returning `fallback` instead of throwing when the body
 * is not valid JSON (e.g. YouTube returns an HTML error page:
 * SyntaxError: Unexpected token '<', "<!DOCTYPE ... is not valid JSON).
 */
function safeParseJson(text: string, fallback: unknown = []): any {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export default async (request: Request, _context: Context) => {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  const music = url.searchParams.get("music") === "true";

  const cacheHeaders = {
    "content-type": "application/json",
    "Cache-Control": "s-maxage=86400, stale-while-revalidate=3600",
  };

  if (!q) {
    return new Response(JSON.stringify([]), {
      headers: cacheHeaders,
    });
  }

  try {
    if (music) {
      const res = await fetch(
        "https://music.youtube.com/youtubei/v1/music/get_search_suggestions?prettyPrint=false",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            Origin: "https://music.youtube.com",
            Referer: "https://music.youtube.com/",
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: "WEB_REMIX",
                clientVersion: "1.20261201.01.00",
                hl: "en",
                gl: "US",
              },
            },
            input: q,
          }),
        },
      );

      if (!res.ok) {
        return new Response(JSON.stringify([]), {
          status: res.status,
          headers: {
            "content-type": "application/json",
            "Cache-Control": "no-store",
          },
        });
      }

      const data = safeParseJson(await res.text(), {});
      const suggestions =
        data.contents?.[0]?.searchSuggestionsSectionRenderer?.contents
          ?.map(
            (s: any) =>
              s.searchSuggestionRenderer?.suggestion?.runs
                ?.map((r: any) => r.text)
                .join("") || null,
          )
          .filter(Boolean) || [];

      return new Response(JSON.stringify(suggestions), {
        headers:
          suggestions.length > 0
            ? cacheHeaders
            : {
                "content-type": "application/json",
                "Cache-Control": "no-store",
              },
      });
    } else {
      const suggestUrl = new URL(
        "https://suggestqueries.google.com/complete/search",
      );
      suggestUrl.searchParams.set("client", "firefox");
      suggestUrl.searchParams.set("ds", "yt");
      suggestUrl.searchParams.set("hl", "en");
      suggestUrl.searchParams.set("gl", "US");
      suggestUrl.searchParams.set("q", q);

      const res = await fetch(suggestUrl.toString());
      if (!res.ok) {
        return new Response(JSON.stringify([]), {
          status: res.status,
          headers: {
            "content-type": "application/json",
            "Cache-Control": "no-store",
          },
        });
      }

      const data = safeParseJson(await res.text(), []);
      const suggestions = Array.isArray(data?.[1]) ? data[1] : [];

      return new Response(JSON.stringify(suggestions), {
        headers:
          suggestions.length > 0
            ? cacheHeaders
            : {
                "content-type": "application/json",
                "Cache-Control": "no-store",
              },
      });
    }
  } catch (error) {
    console.error("Error fetching suggestions:", error);
    return new Response(JSON.stringify([]), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
};

export const config: Config = {
  path: "/search-suggestions",
};
