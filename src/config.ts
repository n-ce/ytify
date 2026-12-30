import { lsGetJSON, lsSetJSON } from "@utils";

export type PanelRatio = "1:1" | "2:3" | "3:4" | "1:2" | "2:5";

/**
 * auto: plays are cached to OPFS as they are played.
 * on-demand: audio is only cached when the user adds a track to the Cached collection.
 * off: OPFS is unused, the Cached collection is hidden and any cache is cleared.
 */
export const CACHING_MODES = ["auto", "on-demand", "off"] as const;
export type CachingMode = (typeof CACHING_MODES)[number];

/**
 * The library renders one shelf at a time. The selection is persisted so the
 * hub reopens on the same shelf across reloads.
 */
export const LIBRARY_TABS = [
  "quickAccess",
  "myCollections",
  "subfeed",
  "playlists",
  "albums",
] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];

/** Ordering for library collection, playlist and album shelves. */
export const LIBRARY_SORTS = ["modified", "name"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

/**
 * Artwork background of the music player.
 * frost / frost-motion: artwork behind a pane that blurs and veils it.
 * blur / blur-motion: artwork behind a pane that only blurs.
 * The -motion variants pan the artwork with the playback progress.
 */
export const PLAYER_BACKGROUNDS = [
  "none",
  "frost",
  "frost-motion",
  "blur",
  "blur-motion",
] as const;
export type PlayerBackground = (typeof PLAYER_BACKGROUNDS)[number];

/** Selectable player volume levels, in percent. */
export const VOLUME_PRESETS = [
  0, 0.2, 0.5, 1, 2, 3, 5, 10, 15, 25, 50, 75, 100,
];

export interface LibrarySections {
  subfeed: boolean;
  listenLater: boolean;
  history: boolean;
  favorites: boolean;
  liked: boolean;
  cached: boolean;
}

export type LibrarySectionKey = keyof LibrarySections;

const defaultLibrarySections: LibrarySections = {
  subfeed: true,
  listenLater: true,
  history: true,
  favorites: true,
  liked: true,
  cached: true,
};

const createDefaultConfig = () => ({
  language: "",
  shareAction: "play" as "play" | "watch",
  quality: "medium" as "low" | "medium" | "high" | "worst",
  stableVolume: false,
  watchMode: "",
  discover: true,
  history: true,
  searchBarLinkCapture: true,
  searchSuggestions: true,
  saveRecentSearches: true,
  loadImage: true,
  playerBackground: "none" as PlayerBackground,
  playerCompact: false,
  panelRatio: "2:5" as PanelRatio,
  roundness: "0.4rem",
  theme: "auto" as "auto" | "light" | "dark",
  persistentShuffle: false,
  durationFilter: "",
  similarContent: false,
  contextualFill: false,
  authorGrouping: false,
  searchFilter: "all",
  volume: "100",
  dbsync: "",
  sortBy: "modified" as "modified" | "name" | "artist" | "duration",
  sortOrder: "desc" as "asc" | "desc",
  cachingMode: "auto" as CachingMode,
  librarySections: { ...defaultLibrarySections },
  libraryTab: "quickAccess" as LibraryTab,
  librarySort: "modified" as LibrarySort,
  sponsorblock: false,
  navidrome: false,
  invidiousInstance: "",
  communityShare: true,
});

export type AppConfig = ReturnType<typeof createDefaultConfig>;

export function normalizeInstanceUrl(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

export function loadConfig(): AppConfig {
  const cfg = createDefaultConfig();
  const saved = lsGetJSON<Record<string, unknown> | null>("config", null);
  if (saved) {
    (Object.keys(cfg) as (keyof AppConfig)[]).forEach((key) => {
      if (saved[key] === undefined) return;
      if (
        key === "librarySections" &&
        typeof saved[key] === "object" &&
        saved[key] !== null
      ) {
        const sections = { ...(saved[key] as Record<string, unknown>) };
        delete sections.frequentlyPlayed;
        delete sections.gallery;
        delete sections.featured;
        delete sections.discovery;
        cfg.librarySections = {
          ...defaultLibrarySections,
          ...(sections as Partial<LibrarySections>),
        };
      } else {
        (cfg as Record<keyof AppConfig, unknown>)[key] = saved[key];
      }
    });
  }

  // Guard against hand-edited or stale values before they can drive cache writes.
  if (!CACHING_MODES.includes(cfg.cachingMode)) cfg.cachingMode = "auto";
  if (!PLAYER_BACKGROUNDS.includes(cfg.playerBackground))
    cfg.playerBackground = "none";
  if (cfg.shareAction !== "play" && cfg.shareAction !== "watch")
    cfg.shareAction = "play";
  if (!LIBRARY_TABS.includes(cfg.libraryTab)) cfg.libraryTab = "quickAccess";
  if (!LIBRARY_SORTS.includes(cfg.librarySort)) cfg.librarySort = "modified";

  return cfg;
}

/* Transitory local saves thats not supposed to be transferrable */

const createDefaultDrawer = () => ({
  recentSearches: [] as string[],
  lastMainFeature: "search" as "search" | "discover" | "library",
  lastList: null as { id: string; type: string; shared?: boolean } | null,
});

export type AppDrawer = ReturnType<typeof createDefaultDrawer>;

export function loadDrawer(): AppDrawer {
  const d = createDefaultDrawer();
  const saved = lsGetJSON<Record<string, unknown> | null>("drawer", null);
  if (saved) {
    let hadLegacy = false;
    if ("libraryPlays" in saved) {
      delete saved.libraryPlays;
      hadLegacy = true;
    }
    if ("discovery" in saved) {
      delete saved.discovery;
      hadLegacy = true;
    }
    (Object.keys(d) as (keyof AppDrawer)[]).forEach((key) => {
      if (saved[key] === undefined) return;
      if (
        key === "lastMainFeature" &&
        saved[key] !== "search" &&
        saved[key] !== "discover" &&
        saved[key] !== "library"
      )
        return;
      (d as Record<keyof AppDrawer, unknown>)[key] = saved[key];
    });
    if (hadLegacy) {
      lsSetJSON("drawer", d);
    }
  }
  return d;
}
