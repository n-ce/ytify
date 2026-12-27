import { Context, Config } from "@netlify/edge-functions";

const YTM_ALBUMS_PARAMS = "EgWKAQIYAWoKEAMQBBAJEAoQBQ==";
const AVATAR_HOST = /(^|\.)(googleusercontent\.com|ggpht\.com)$/;
const ALBUM_TYPE_LABELS = new Set(["album", "ep", "single"]);

function safeParseJson(text: string, fallback: unknown = {}): any {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function getThumbnailId(url?: string): string {
  if (!url) return "";
  const fullUrl = url.startsWith("//") ? `https:${url}` : url;
  try {
    const parsed = new URL(fullUrl);
    if (!AVATAR_HOST.test(parsed.hostname)) return "";
    const parts = parsed.pathname.split("/").filter(Boolean);
    const id = parts.pop()?.split("=")[0] || "";
    if (!id) return "";
    return parts.length ? `/${parts.join("/")}/${id}` : `/${id}`;
  } catch {
    return "";
  }
}

function pickBestThumbnail(thumbnails?: { url?: string; width?: number }[]) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return "";
  const sorted = [...thumbnails].sort(
    (a, b) => (b.width || 0) - (a.width || 0),
  );
  return sorted[0]?.url || "";
}

function mapAlbumRenderer(renderer: any) {
  const id = renderer?.navigationEndpoint?.browseEndpoint?.browseId;
  if (!id || typeof id !== "string") return null;

  const titleRuns =
    renderer?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text
      ?.runs;
  const name = Array.isArray(titleRuns)
    ? titleRuns
        .map((r: any) => r?.text || "")
        .join("")
        .trim()
    : "";
  if (!name) return null;

  const subtitleRuns =
    renderer?.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text
      ?.runs;
  let author = "";
  let year = "";

  if (Array.isArray(subtitleRuns)) {
    const authors: string[] = [];
    for (const run of subtitleRuns) {
      const text = (run?.text || "").trim();
      if (!text || text === "•") continue;
      if (ALBUM_TYPE_LABELS.has(text.toLowerCase())) continue;
      if (/^\d{4}$/.test(text)) {
        year = text;
        continue;
      }
      authors.push(text);
    }
    author = authors.join(", ");
  }

  const thumbs = renderer?.thumbnail?.musicThumbnailRenderer?.thumbnail
    ?.thumbnails as { url?: string; width?: number }[] | undefined;
  const img = getThumbnailId(pickBestThumbnail(thumbs));
  const playlistId =
    renderer?.overlay?.musicItemThumbnailOverlayRenderer?.content
      ?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchPlaylistEndpoint
      ?.playlistId;

  return {
    id,
    name,
    author,
    ...(year ? { year } : {}),
    ...(playlistId ? { playlistId } : {}),
    img,
    type: "album" as const,
  };
}

function extractAlbums(data: any) {
  const sections =
    data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents;
  if (!Array.isArray(sections)) return [];

  const albums = [];
  for (const section of sections) {
    const contents = section?.musicShelfRenderer?.contents;
    if (!Array.isArray(contents)) continue;
    for (const entry of contents) {
      const mapped = mapAlbumRenderer(entry?.musicResponsiveListItemRenderer);
      if (mapped) albums.push(mapped);
    }
  }
  return albums;
}

export default async (request: Request, _context: Context) => {
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();

  const cacheHeaders = {
    "content-type": "application/json",
    "Cache-Control": "s-maxage=3600, stale-while-revalidate=600",
  };
  const noStoreHeaders = {
    "content-type": "application/json",
    "Cache-Control": "no-store",
  };

  if (!q) {
    return new Response(JSON.stringify([]), { headers: noStoreHeaders });
  }

  try {
    const res = await fetch(
      "https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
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
          query: q,
          params: YTM_ALBUMS_PARAMS,
        }),
      },
    );

    if (!res.ok) {
      return new Response(JSON.stringify([]), {
        status: res.status,
        headers: noStoreHeaders,
      });
    }

    const data = safeParseJson(await res.text(), {});
    const albums = extractAlbums(data);

    return new Response(JSON.stringify(albums), {
      headers: albums.length > 0 ? cacheHeaders : noStoreHeaders,
    });
  } catch (error) {
    console.error("Error searching albums:", error);
    return new Response(JSON.stringify([]), {
      status: 500,
      headers: noStoreHeaders,
    });
  }
};

export const config: Config = {
  path: "/search-albums",
};
