import { convertSStoHHMMSS } from "@utils";
import {
  isMixedContentLocalHttp,
  isNavidromeConfigured,
  loadNavidromeConfig,
  makeNdAlbumId,
  makeNdArtistId,
  makeNdPlaylistId,
  makeNdTrackId,
} from "./config";
import {
  CODEC_LABELS,
  type NavidromeConfig,
  type SubsonicAlbum,
  type SubsonicArtist,
  type SubsonicGenre,
  type SubsonicPlaylist,
  type SubsonicSong,
  type SubsonicStructuredLyrics,
} from "./types";

const API_VERSION = "1.16.1";
const CLIENT_NAME = "ytify";

const SUBSONIC_ERRORS: Record<number, string> = {
  10: "Missing required parameter",
  20: "Incompatible Subsonic API version",
  30: "Server requires a newer API version",
  40: "Wrong username or password",
  41: "Token authentication is not supported by this server",
  50: "User is not authorized for this action",
  70: "Requested item was not found",
};

const QUALITY_BITRATE_MAP: Record<string, number> = {
  worst: 64,
  low: 96,
  medium: 128,
  high: 256,
};

interface SubsonicEnvelope<T> {
  "subsonic-response": {
    status: "ok" | "failed";
    version: string;
    type?: string;
    serverVersion?: string;
    openSubsonic?: boolean;
    error?: { code: number; message: string };
  } & T;
}

export function buildSubsonicUrl(
  endpoint: string,
  params: Record<string, string | number | boolean | undefined> = {},
  cfg: NavidromeConfig = loadNavidromeConfig(),
): string {
  const url = new URL(`${cfg.url}/rest/${endpoint}.view`);
  url.searchParams.set("u", cfg.username);
  url.searchParams.set("t", cfg.token);
  url.searchParams.set("s", cfg.salt);
  url.searchParams.set("v", API_VERSION);
  url.searchParams.set("c", CLIENT_NAME);
  url.searchParams.set("f", "json");
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

export function normalizeCodec(suffix?: string, contentType?: string): string {
  const s = (suffix || "").toLowerCase().trim().replace(/^\./, "");
  const ct = (contentType || "").toLowerCase();

  if (s === "opus" || ct.includes("opus")) return "opus";
  if (s === "flac" || ct.includes("flac")) return "flac";
  if (s === "mp3" || ct.includes("mpeg")) return "mp3";
  if (s === "wav" || s === "wave" || ct.includes("wav")) return "wav";
  if (s === "ogg" || s === "oga" || ct.includes("vorbis")) return "ogg";
  if (s === "alac" || ct.includes("alac")) return "alac";
  if (s === "aac" || s === "adts" || ct.includes("aac")) return "aac";
  if (s === "m4a" || ct.includes("mp4")) {
    if (ct.includes("alac")) return "alac";
    return "aac";
  }
  if (s) return s;
  if (ct.startsWith("audio/")) return ct.slice(6).split(";")[0].trim();
  return "other";
}

export function getCodecLabel(codec: string): string {
  return CODEC_LABELS[codec] || codec.toUpperCase();
}

export function isHiResAudio(
  bitDepth?: number,
  samplingRate?: number,
): boolean {
  return (bitDepth || 0) > 16 || (samplingRate || 0) > 48000;
}

export function formatCodecBadge(meta?: TrackAudioMeta): string {
  if (!meta) return "";
  const codec = normalizeCodec(meta.suffix, meta.contentType);
  const label = getCodecLabel(codec);
  if (meta.bitDepth && meta.samplingRate) {
    const khz = Number((meta.samplingRate / 1000).toFixed(1));
    return `${label} ${meta.bitDepth}/${khz}`;
  }
  if (meta.bitRate) return `${label} ${meta.bitRate}`;
  return label;
}

export function getCoverArtUrl(
  coverArtId?: string,
  size = 360,
  cfg: NavidromeConfig = loadNavidromeConfig(),
): string {
  if (!coverArtId || !isNavidromeConfigured(cfg)) return "";
  return buildSubsonicUrl("getCoverArt", { id: coverArtId, size }, cfg);
}

export function getStreamUrl(
  rawSongId: string,
  quality = "medium",
  cfg: NavidromeConfig = loadNavidromeConfig(),
): string {
  if (!rawSongId || !isNavidromeConfigured(cfg)) return "";
  if (cfg.transcodeFormat === "raw") {
    return buildSubsonicUrl("stream", { id: rawSongId, format: "raw" }, cfg);
  }
  const bitRate = cfg.maxBitRate || QUALITY_BITRATE_MAP[quality] || 128;
  return buildSubsonicUrl(
    "stream",
    {
      id: rawSongId,
      format: cfg.transcodeFormat,
      maxBitRate: bitRate,
    },
    cfg,
  );
}

export async function subsonicRequest<T>(
  endpoint: string,
  params: Record<string, string | number | boolean | undefined> = {},
  options: { cfg?: NavidromeConfig; signal?: AbortSignal } = {},
): Promise<SubsonicEnvelope<T>["subsonic-response"]> {
  const cfg = options.cfg || loadNavidromeConfig();
  if (!cfg.url || !cfg.username || !cfg.salt || !cfg.token) {
    throw new Error("Navidrome is not configured");
  }

  const url = buildSubsonicUrl(endpoint, params, cfg);
  let res: Response;
  try {
    res = await fetch(url, { signal: options.signal });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new Error(
      isMixedContentLocalHttp(cfg.url)
        ? `Blocked by browser: HTTPS pages can't reach non-localhost HTTP addresses like ${cfg.url} (Firefox & Safari block mixed content). Serve Navidrome over HTTPS — e.g. "tailscale serve --bg 4533" (online) or "caddy reverse-proxy --from https://<lan-ip> --to localhost:4533 --internal-certs" (offline LAN).`
        : `Cannot reach Navidrome at ${cfg.url}. Check URL, server status, and CORS.`,
    );
  }

  if (!res.ok) {
    throw new Error(`Navidrome HTTP ${res.status}`);
  }

  const data = (await res.json()) as SubsonicEnvelope<T>;
  const body = data?.["subsonic-response"];
  if (!body) {
    throw new Error("Invalid OpenSubsonic response");
  }
  if (body.status !== "ok") {
    const code = body.error?.code ?? 0;
    const msg =
      SUBSONIC_ERRORS[code] ||
      body.error?.message ||
      `Subsonic error (${code})`;
    throw new Error(msg);
  }
  return body;
}

export async function pingServer(cfg: NavidromeConfig) {
  const res = await subsonicRequest<Record<string, never>>("ping", {}, { cfg });
  return {
    type: res.type || "subsonic",
    serverVersion: res.serverVersion || res.version || "",
    openSubsonic: Boolean(res.openSubsonic),
  };
}

export async function fetchAlbumList(
  type: string,
  size = 60,
  offset = 0,
  extra: Record<string, string | number | undefined> = {},
): Promise<SubsonicAlbum[]> {
  const res = await subsonicRequest<{
    albumList2?: { album?: SubsonicAlbum[] };
  }>("getAlbumList2", { type, size, offset, ...extra });
  return res.albumList2?.album || [];
}

export async function fetchAlbum(
  rawId: string,
): Promise<(SubsonicAlbum & { song?: SubsonicSong[] }) | null> {
  const res = await subsonicRequest<{
    album?: SubsonicAlbum & { song?: SubsonicSong[] };
  }>("getAlbum", { id: rawId });
  return res.album || null;
}

export async function fetchArtists(): Promise<SubsonicArtist[]> {
  const res = await subsonicRequest<{
    artists?: { index?: Array<{ artist?: SubsonicArtist[] }> };
  }>("getArtists");
  const groups = res.artists?.index || [];
  const out: SubsonicArtist[] = [];
  for (const g of groups) {
    if (g.artist) out.push(...g.artist);
  }
  return out;
}

export async function fetchArtist(
  rawId: string,
): Promise<(SubsonicArtist & { album?: SubsonicAlbum[] }) | null> {
  const res = await subsonicRequest<{
    artist?: SubsonicArtist & { album?: SubsonicAlbum[] };
  }>("getArtist", { id: rawId });
  return res.artist || null;
}

export async function fetchTopSongs(
  artistName: string,
  count = 50,
): Promise<SubsonicSong[]> {
  const res = await subsonicRequest<{ topSongs?: { song?: SubsonicSong[] } }>(
    "getTopSongs",
    { artist: artistName, count },
  );
  return res.topSongs?.song || [];
}

export async function fetchPlaylists(): Promise<SubsonicPlaylist[]> {
  const res = await subsonicRequest<{
    playlists?: { playlist?: SubsonicPlaylist[] };
  }>("getPlaylists");
  return res.playlists?.playlist || [];
}

export async function fetchPlaylist(
  rawId: string,
): Promise<(SubsonicPlaylist & { entry?: SubsonicSong[] }) | null> {
  const res = await subsonicRequest<{
    playlist?: SubsonicPlaylist & { entry?: SubsonicSong[] };
  }>("getPlaylist", { id: rawId });
  return res.playlist || null;
}

export async function fetchGenres(): Promise<SubsonicGenre[]> {
  const res = await subsonicRequest<{ genres?: { genre?: SubsonicGenre[] } }>(
    "getGenres",
  );
  return res.genres?.genre || [];
}

export async function fetchSongsByGenre(
  genre: string,
  count = 200,
  offset = 0,
): Promise<SubsonicSong[]> {
  const res = await subsonicRequest<{
    songsByGenre?: { song?: SubsonicSong[] };
  }>("getSongsByGenre", { genre, count, offset });
  return res.songsByGenre?.song || [];
}

export async function fetchStarred(): Promise<{
  artists: SubsonicArtist[];
  albums: SubsonicAlbum[];
  songs: SubsonicSong[];
}> {
  const res = await subsonicRequest<{
    starred2?: {
      artist?: SubsonicArtist[];
      album?: SubsonicAlbum[];
      song?: SubsonicSong[];
    };
  }>("getStarred2");
  return {
    artists: res.starred2?.artist || [],
    albums: res.starred2?.album || [],
    songs: res.starred2?.song || [],
  };
}

export async function fetchSong(rawId: string): Promise<SubsonicSong | null> {
  const res = await subsonicRequest<{ song?: SubsonicSong }>("getSong", {
    id: rawId,
  });
  return res.song || null;
}

export async function fetchSimilarSongs(
  rawId: string,
  count = 25,
): Promise<SubsonicSong[]> {
  const res = await subsonicRequest<{
    similarSongs2?: { song?: SubsonicSong[] };
  }>("getSimilarSongs2", { id: rawId, count });
  return res.similarSongs2?.song || [];
}

export async function fetchLyricsBySongId(
  rawId: string,
): Promise<SubsonicStructuredLyrics[]> {
  const res = await subsonicRequest<{
    lyricsList?: { structuredLyrics?: SubsonicStructuredLyrics[] };
  }>("getLyricsBySongId", { id: rawId });
  return res.lyricsList?.structuredLyrics || [];
}

export async function fetchSearch3(
  query: string,
  counts: {
    songCount?: number;
    songOffset?: number;
    albumCount?: number;
    albumOffset?: number;
    artistCount?: number;
    artistOffset?: number;
  },
  signal?: AbortSignal,
): Promise<{
  songs: SubsonicSong[];
  albums: SubsonicAlbum[];
  artists: SubsonicArtist[];
}> {
  const res = await subsonicRequest<{
    searchResult3?: {
      song?: SubsonicSong[];
      album?: SubsonicAlbum[];
      artist?: SubsonicArtist[];
    };
  }>(
    "search3",
    {
      query,
      songCount: counts.songCount ?? 0,
      songOffset: counts.songOffset ?? 0,
      albumCount: counts.albumCount ?? 0,
      albumOffset: counts.albumOffset ?? 0,
      artistCount: counts.artistCount ?? 0,
      artistOffset: counts.artistOffset ?? 0,
    },
    { signal },
  );
  return {
    songs: res.searchResult3?.song || [],
    albums: res.searchResult3?.album || [],
    artists: res.searchResult3?.artist || [],
  };
}

export async function setStarred(
  rawId: string,
  starred: boolean,
  kind: "track" | "album" | "artist" = "track",
): Promise<void> {
  const paramKey =
    kind === "album" ? "albumId" : kind === "artist" ? "artistId" : "id";
  await subsonicRequest(starred ? "star" : "unstar", { [paramKey]: rawId });
}

export async function sendScrobble(
  rawId: string,
  submission: boolean,
): Promise<void> {
  const cfg = loadNavidromeConfig();
  if (!cfg.scrobble || !isNavidromeConfigured(cfg)) return;
  await subsonicRequest(
    "scrobble",
    {
      id: rawId,
      submission,
      ...(submission ? { time: Date.now() } : {}),
    },
    { cfg },
  ).catch(() => {});
}

export async function startServerScan(): Promise<{
  scanning: boolean;
  count?: number;
}> {
  const res = await subsonicRequest<{
    scanStatus?: { scanning: boolean; count?: number };
  }>("startScan");
  return res.scanStatus || { scanning: true };
}

/* Mappers to ytify's shared TrackItem / YTItem / YTListItem shapes */

export function songToTrackItem(
  song: SubsonicSong,
  cfg: NavidromeConfig = loadNavidromeConfig(),
  showBadge = cfg.showFormatBadge,
): YTItem {
  const audioMeta: TrackAudioMeta = {
    suffix: song.suffix,
    bitRate: song.bitRate,
    bitDepth: song.bitDepth,
    samplingRate: song.samplingRate,
    size: song.size,
    contentType: song.contentType,
    year: song.year,
    genre: song.genre,
    playCount: song.playCount,
    starred: Boolean(song.starred),
    track: song.track,
    discNumber: song.discNumber,
  };
  const badge = showBadge ? formatCodecBadge(audioMeta) : "";
  const subParts = [badge, song.album].filter(Boolean);
  return {
    id: makeNdTrackId(song.id),
    title: song.title || "Untitled",
    author: song.artist || "",
    authorId: song.artistId ? makeNdArtistId(song.artistId) : "",
    albumId: song.albumId ? makeNdAlbumId(song.albumId) : undefined,
    albumTitle: song.album,
    duration: convertSStoHHMMSS(song.duration || 0),
    img: getCoverArtUrl(song.coverArt || song.albumId, 300, cfg),
    subtext: subParts.join(" • "),
    type: "song",
    audioMeta,
    context: { src: "navidrome", id: song.album || "Navidrome" },
  };
}

export function albumToListItem(
  album: SubsonicAlbum,
  cfg: NavidromeConfig = loadNavidromeConfig(),
): YTAlbumItem {
  return {
    id: makeNdAlbumId(album.id),
    name: album.name,
    author: album.artist || "",
    year: album.year ? String(album.year) : "",
    img: getCoverArtUrl(album.coverArt || album.id, 360, cfg),
    type: "album",
  };
}

export function artistToListItem(
  artist: SubsonicArtist,
  cfg: NavidromeConfig = loadNavidromeConfig(),
): YTArtistItem {
  return {
    id: makeNdArtistId(artist.id),
    name: artist.name,
    subscribers: artist.albumCount
      ? `${artist.albumCount} album${artist.albumCount === 1 ? "" : "s"}`
      : "",
    img:
      getCoverArtUrl(artist.coverArt || artist.id, 360, cfg) ||
      artist.artistImageUrl ||
      "",
    type: "artist",
  };
}

export function playlistToListItem(
  playlist: SubsonicPlaylist,
  cfg: NavidromeConfig = loadNavidromeConfig(),
): YTPlaylistItem {
  return {
    id: makeNdPlaylistId(playlist.id),
    name: playlist.name,
    author: playlist.owner || "",
    videoCount: playlist.songCount ? `${playlist.songCount} items` : "",
    img: getCoverArtUrl(playlist.coverArt || playlist.id, 360, cfg),
    type: "playlist",
  };
}
