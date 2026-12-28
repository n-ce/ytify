import { createSignal } from "solid-js";
import { lsGetJSON, lsRemove, lsSetJSON } from "@utils";
import { md5 } from "./md5";
import type { NavidromeConfig, NdParsedId } from "./types";

export const ND_STORAGE_KEY = "plugin_navidrome";
export const ND_HISTORY_KEY = "plugin_navidrome_history";
const MAX_HISTORY_ITEMS = 200;

export const defaultNavidromeConfig = (): NavidromeConfig => ({
  url: "",
  username: "",
  salt: "",
  token: "",
  transcodeFormat: "raw",
  maxBitRate: 0,
  scrobble: true,
  showFormatBadge: true,
  lastIndexedAt: 0,
  serverVersion: "",
  serverType: "",
  openSubsonic: false,
  lastTab: "albums",
  lastCodec: "all",
});

const [ndVersion, setNdVersion] = createSignal(0);

export function getNdVersion(): number {
  return ndVersion();
}

export function bumpNdVersion(): void {
  setNdVersion((v) => v + 1);
}

export function loadNavidromeConfig(): NavidromeConfig {
  const base = defaultNavidromeConfig();
  const saved = lsGetJSON<Partial<NavidromeConfig> | null>(
    ND_STORAGE_KEY,
    null,
  );
  if (!saved || typeof saved !== "object") return base;
  return {
    ...base,
    ...saved,
    url: typeof saved.url === "string" ? normalizeServerUrl(saved.url) : "",
    transcodeFormat:
      saved.transcodeFormat &&
      ["raw", "opus", "mp3", "aac"].includes(saved.transcodeFormat)
        ? saved.transcodeFormat
        : "raw",
    maxBitRate:
      typeof saved.maxBitRate === "number" && saved.maxBitRate >= 0
        ? saved.maxBitRate
        : 0,
  };
}

export function saveNavidromeConfig(cfg: NavidromeConfig): void {
  lsSetJSON(ND_STORAGE_KEY, {
    ...cfg,
    url: normalizeServerUrl(cfg.url),
  });
  bumpNdVersion();
}

export function clearNavidromeConfig(): void {
  lsRemove(ND_STORAGE_KEY);
  lsRemove(ND_HISTORY_KEY);
  bumpNdVersion();
}

export function isNavidromeConfigured(cfg = loadNavidromeConfig()): boolean {
  return Boolean(cfg.url && cfg.username && cfg.salt && cfg.token);
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

export function isMixedContentLocalHttp(url: string): boolean {
  if (typeof location === "undefined" || location.protocol !== "https:") {
    return false;
  }
  try {
    const parsed = new URL(normalizeServerUrl(url));
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host !== "localhost" &&
      host !== "127.0.0.1" &&
      host !== "::1" &&
      host !== "[::1]"
    );
  } catch {
    return false;
  }
}

export function generateSalt(length = 12): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const arr = new Uint8Array(length);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => chars[b % chars.length]).join("");
  }
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function computeSubsonicAuth(
  password: string,
  salt = generateSalt(),
): { salt: string; token: string } {
  return {
    salt,
    token: md5(password + salt),
  };
}

/* Namespaced ID helpers */

export function isNavidromeId(id?: string | null): boolean {
  return Boolean(id && id.startsWith("nd:"));
}

export function makeNdTrackId(rawId: string): string {
  return rawId.startsWith("nd:") ? rawId : `nd:${rawId}`;
}

export function makeNdAlbumId(rawId: string): string {
  return rawId.startsWith("nd:album:") ? rawId : `nd:album:${rawId}`;
}

export function makeNdArtistId(rawId: string): string {
  return rawId.startsWith("nd:artist:") ? rawId : `nd:artist:${rawId}`;
}

export function makeNdPlaylistId(rawId: string): string {
  return rawId.startsWith("nd:playlist:") ? rawId : `nd:playlist:${rawId}`;
}

export function makeNdGenreId(name: string): string {
  return `nd:genre:${encodeURIComponent(name)}`;
}

export function parseNdId(id: string): NdParsedId | null {
  if (!id || !id.startsWith("nd:")) return null;
  const rest = id.slice(3);
  if (rest.startsWith("album:")) {
    return { kind: "album", rawId: rest.slice(6) };
  }
  if (rest.startsWith("artist:")) {
    return { kind: "artist", rawId: rest.slice(7) };
  }
  if (rest.startsWith("playlist:")) {
    return { kind: "playlist", rawId: rest.slice(9) };
  }
  if (rest.startsWith("genre:")) {
    return { kind: "genre", rawId: decodeURIComponent(rest.slice(6)) };
  }
  return { kind: "track", rawId: rest };
}

/* Dedicated Navidrome history (kept strictly separate from ytify library) */

export function getNavidromeHistory(): TrackItem[] {
  const list = lsGetJSON<TrackItem[]>(ND_HISTORY_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function addNavidromeHistory(track: TrackItem): void {
  if (!track?.id || !isNavidromeId(track.id)) return;
  const entry: TrackItem = {
    ...track,
    modified: Date.now(),
    context: { src: "navidrome", id: "Navidrome" },
  };
  const next = [
    entry,
    ...getNavidromeHistory().filter((item) => item.id !== track.id),
  ].slice(0, MAX_HISTORY_ITEMS);
  lsSetJSON(ND_HISTORY_KEY, next);
  bumpNdVersion();
}

export function clearNavidromeHistory(): void {
  lsRemove(ND_HISTORY_KEY);
  bumpNdVersion();
}
