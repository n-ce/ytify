import { createEffect, createRoot, createStore } from "solid-js";
import {
  shuffle,
  convertSStoHHMMSS,
  parseDuration,
  clamp,
  isTopicAuthor,
  normalizeAuthorKey,
  pickImage,
  withTopicSuffix,
  lsSet,
  getSavedProgress,
  setSavedProgress,
  removeSavedProgress,
} from "@utils";
import {
  loadConfig,
  loadDrawer,
  PLAYER_BACKGROUNDS,
  VOLUME_PRESETS,
  type AppConfig,
  type AppDrawer,
  type LibrarySectionKey,
  type PlayerBackground,
} from "@config";
import {
  addToCollection,
  recordTrackPlay,
  cacheTrackOnFinished,
  getLibraryAlbums,
} from "@modules/library";
import { player } from "@modules/playback";
import { applyPanelRatio, cssVar, themer } from "@modules/theme";
import { checkSponsorBlock, clearSponsorSegments } from "@modules/sponsorBlock";

export const params = new URL(
  typeof location !== "undefined" ? location.href : "https://ytify.app/",
).searchParams;

export type MainFeature =
  | "queue"
  | "search"
  | "discover"
  | "library"
  | "navidrome"
  | "list"
  | "settings";
type SidePanel = "player";

type NavState = {
  active: MainFeature;
} & {
  [key in MainFeature]: {
    ref: HTMLElement | null;
  };
} & {
  [key in SidePanel]: {
    ref: HTMLElement | null;
    state: boolean;
  };
};

const createNavInitialState = (): NavState => ({
  active: "search",
  player: { ref: null, state: false },
  queue: { ref: null },
  search: { ref: null },
  discover: { ref: null },
  library: { ref: null },
  navidrome: { ref: null },
  list: { ref: null },
  settings: { ref: null },
});

const blankImage =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

type PlayerState = {
  stream: TrackItem & { albumId?: string };
  audio: HTMLAudioElement;
  context: {
    src: Context;
    id: string;
  };
  currentTime: number;
  fullDuration: number;
  playbackRate: number;
  loop: boolean;
  volume: number;
  status: string;
  playbackState: "none" | "playing" | "paused" | "loading";
  mediaArtwork: string;
  supportsOpus: Promise<boolean>;
  data: {};
  isMusic: boolean;
  audioURL: string;
  videoURL: string;
  isWatching: boolean;
  saveProgress: boolean;
  proxy: string;
  lrcSync?: (d: number) => void;
};

const createAudioElement = (): HTMLAudioElement => {
  if (typeof Audio !== "undefined") return new Audio();
  return {
    volume: 1,
    currentTime: 0,
    playbackRate: 1,
    loop: false,
    src: "",
    duration: 0,
    play: async () => {},
    pause: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLAudioElement;
};

const audio = createAudioElement();

const createPlayerInitialState = (initialConfig: AppConfig): PlayerState => ({
  audio,
  playbackState: "none",
  context: { id: "", src: "" },
  status: "",
  currentTime: 0,
  fullDuration: 0,
  playbackRate: 1.0,
  loop: false,
  volume: parseFloat(initialConfig.volume) / 100,
  stream: {
    title: "",
    author: "",
    authorId: "",
    id: "",
    duration: "",
  },
  mediaArtwork: blankImage,
  supportsOpus:
    typeof navigator !== "undefined" && navigator.mediaCapabilities
      ? navigator.mediaCapabilities
          .decodingInfo({
            type: "file",
            audio: {
              contentType: "audio/webm;codecs=opus",
            },
          })
          .then((res) => res.supported)
      : Promise.resolve(false),
  data: {},
  isMusic: true,
  audioURL: "",
  videoURL: "",
  isWatching: Boolean(initialConfig.watchMode),
  saveProgress: Boolean(params.get("t")),
  proxy: "",
});

const createSearchInitialState = () => ({
  query: "",
  results: [] as (YTItem | YTListItem)[],
  isLoading: false,
  page: 1,
  suggestions: {
    data: [] as string[],
    index: -1,
    controller: new AbortController(),
  },
  observer: { disconnect() {} } as IntersectionObserver,
});

const createListInitialState = () => ({
  isLoading: false,
  isSubscribed: false,
  isSortable: false,
  isReversed: false,
  isShared: false,
  showStreamsNumber: false,
  list: [] as YTItem[],
  length: 0,
  reservedCollections: [
    "history",
    "favorites",
    "liked",
    "listenLater",
    "channels",
    "playlists",
    "cached",
  ],
  name: "",
  url: "",
  type: "collection" as "channels" | "playlists" | "collection" | "album",
  id: "",
  page: 1,
  author: "",
  img: "",
  hasContinuation: false,
  artistAlbums: [] as YTAlbumItem[],
  artistEps: [] as YTAlbumItem[],
  artistFeaturedOn: [] as YTPlaylistItem[],
  artistRelated: [] as YTArtistItem[],
  observer: { disconnect() {} } as IntersectionObserver,
});

const initialConfig = loadConfig();
const initialDrawer = loadDrawer();

const nl =
  typeof navigator !== "undefined" && navigator.language
    ? navigator.language.slice(0, 2)
    : "en";
const hasLocales = typeof Locales !== "undefined";
const initLocale =
  initialConfig.language || (hasLocales && Locales.includes(nl) ? nl : "en");

export const [store, setStore] = createStore<{
  useSaavn: boolean;
  api: string;
  updater?: () => void;
  actionsMenu?: TrackItem & { albumId?: string };
  snackbar?: string;
  syncState?: SyncState;
  locale: string;
  translations: Record<TranslationKeys, string> | {};
  libraryUpdated: number;
  config: AppConfig;
  drawer: AppDrawer;
  nav: NavState;
  player: PlayerState;
  queue: {
    list: TrackItem[];
    history: TrackItem[];
    isLoading: boolean;
  };
  search: ReturnType<typeof createSearchInitialState>;
  list: ReturnType<typeof createListInitialState>;
}>({
  api: import.meta.env.DEV ? "" : "https://api.ytify.workers.dev",
  useSaavn: true,
  locale: initLocale,
  translations: {},
  libraryUpdated: 0,
  config: initialConfig,
  drawer: initialDrawer,
  nav: createNavInitialState(),
  player: createPlayerInitialState(initialConfig),
  queue: {
    list: [],
    history: [],
    isLoading: false,
  },
  search: createSearchInitialState(),
  list: createListInitialState(),
});

export function setConfig<K extends keyof AppConfig>(
  key: K,
  val: AppConfig[K],
) {
  setStore((s) => {
    s.config[key] = val;
  });
}

export function setDrawer<K extends keyof AppDrawer>(
  key: K,
  val: AppDrawer[K],
) {
  setStore((s) => {
    s.drawer[key] = val;
  });
}

export function setLibrarySection(key: LibrarySectionKey, val: boolean) {
  setStore((s) => {
    s.config.librarySections[key] = val;
  });
}

export function setPlayerBackground(background: PlayerBackground) {
  if (!PLAYER_BACKGROUNDS.includes(background)) return;
  setConfig("playerBackground", background);
}

export function t(key: TranslationKeys, value: string = ""): string {
  const translations = store.translations as Record<TranslationKeys, string>;
  const translatedString = translations[key] || (key as string);
  return value ? translatedString.replace("$", value) : translatedString;
}

export async function updateLang() {
  document.documentElement.lang = store.locale;

  const json = await import(`./locales/${store.locale}.json`);

  setStore((s) => {
    s.translations = json.default;
  });
  return true;
}

function syncParamsFromLocation() {
  if (typeof location === "undefined") return;
  const fresh = new URLSearchParams(location.search);
  for (const key of Array.from(params.keys())) {
    params.delete(key);
  }
  fresh.forEach((value, key) => {
    params.set(key, value);
  });
}

function getCleanHref(targetFeature: MainFeature): string {
  if (typeof location === "undefined") return "";
  syncParamsFromLocation();
  const url = new URL(location.href);
  url.searchParams.delete("discover");
  url.searchParams.delete("library");
  url.searchParams.delete("navidrome");
  params.delete("discover");
  params.delete("library");
  params.delete("navidrome");

  let query = url.searchParams.toString();
  if (targetFeature === "discover") {
    params.set("discover", "");
    query = query ? `${query}&discover` : "discover";
  } else if (targetFeature === "library") {
    params.set("library", "");
    query = query ? `${query}&library` : "library";
  } else if (targetFeature === "navidrome") {
    params.set("navidrome", "");
    query = query ? `${query}&navidrome` : "navidrome";
  }
  return url.pathname + (query ? `?${query}` : "") + url.hash;
}

export function openSubView(feature: MainFeature) {
  if (store.nav.active !== feature) {
    if (typeof history !== "undefined") {
      const href = getCleanHref(feature);
      history.pushState(
        { panel: feature === "search" ? null : feature },
        "",
        href,
      );
    }
    setStore((s) => {
      s.nav.active = feature;
    });
  }
}

export function closeSubView() {
  if (typeof history !== "undefined" && history.state?.panel) {
    history.back();
  } else {
    if (typeof history !== "undefined") {
      history.replaceState(
        { ...history.state, panel: null },
        "",
        getCleanHref("search"),
      );
    }
    setStore((s) => {
      s.nav.active = "search";
    });
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", (e) => {
    syncParamsFromLocation();
    const panel: MainFeature =
      e.state?.panel ||
      (params.has("discover")
        ? "discover"
        : params.has("library")
          ? "library"
          : params.has("navidrome") && store.config.navidrome
            ? "navidrome"
            : "search");

    setStore((s) => {
      s.nav.active = panel;
    });

    if (panel === "list") {
      const collection = params.get("collection");
      const shared = params.get("si");
      const listType = (
        ["playlist", "channel", "artist", "album"] as const
      ).find((k) => params.has(k));
      if (shared) {
        void import("@modules/library").then((m) =>
          m.fetchCollection(shared, true, undefined, true),
        );
      } else if (collection) {
        void import("@modules/library").then((m) =>
          m.fetchCollection(collection, false, undefined, true),
        );
      } else if (listType) {
        const listId = params.get(listType);
        if (listId && listId !== store.list.id) {
          void getList(listId, listType, false, true);
        }
      }
    }
  });
}

type Params =
  | "q"
  | "s"
  | "nd"
  | "f"
  | "collection"
  | "playlist"
  | "channel"
  | "artist"
  | "album"
  | "si"
  | "t";

const listParams: Params[] = [
  "playlist",
  "channel",
  "artist",
  "album",
  "collection",
  "si",
];

export function updateParam(param: Params, value?: string, push = false) {
  syncParamsFromLocation();
  if (value) {
    if (listParams.includes(param)) {
      listParams.forEach((p) => params.delete(p));
      params.delete("q");
      params.delete("f");
      params.delete("discover");
      params.delete("library");
      params.delete("navidrome");
    }
    if (param === "s") params.delete("nd");
    if (param === "nd") params.delete("s");
    if (param === "q" || param === "f") {
      listParams.forEach((p) => params.delete(p));
      params.delete("discover");
      params.delete("library");
      params.delete("navidrome");
    }
    params.set(param, value);
  } else params.delete(param);

  params.delete("discover");
  params.delete("library");
  params.delete("navidrome");
  let str = params.toString();
  if (store.nav.active === "discover") {
    params.set("discover", "");
    str = str ? `${str}&discover` : "discover";
  } else if (store.nav.active === "library") {
    params.set("library", "");
    str = str ? `${str}&library` : "library";
  } else if (store.nav.active === "navidrome") {
    params.set("navidrome", "");
    str = str ? `${str}&navidrome` : "navidrome";
  }

  if (typeof history !== "undefined" && typeof location !== "undefined") {
    const nextUrl =
      location.origin +
      location.pathname +
      (str ? `?${str}` : "") +
      location.hash;
    if (push) {
      history.pushState(
        { ...history.state, panel: store.nav.active },
        "",
        nextUrl,
      );
    } else {
      history.replaceState(history.state || {}, "", nextUrl);
    }
  }
}

export function playNext() {
  const { stream } = store.player;
  const { list } = store.queue;
  const nextStream = list[0];

  if (!nextStream) return;

  setStore((s) => {
    if (stream.id) s.queue.history.unshift({ ...stream });
    s.player.stream = nextStream;
    s.player.context = {
      id: nextStream.context?.id || "",
      src: nextStream.context?.src || "",
    };
    let newList = s.queue.list.slice(1);
    if (newList.length > 1) {
      if (s.config.persistentShuffle) newList = shuffle(newList);
      if (s.config.authorGrouping) newList = groupQueueByAuthor(newList);
    }
    s.queue.list = newList;
  });
  player(nextStream.id);
}

export function playPrev() {
  const { stream } = store.player;
  const { history } = store.queue;

  const prevStream = history[0];
  if (!prevStream) return;

  setStore((s) => {
    s.queue.history.shift();
    if (stream.id) s.queue.list.unshift({ ...stream });
    s.player.stream = prevStream;
    s.player.context = {
      id: prevStream.context?.id || "",
      src: prevStream.context?.src || "",
    };
  });
  player(prevStream.id);
}

export function setVolume(volume: number) {
  const vol = clamp(volume, 0, 1);
  audio.volume = vol;
  setStore((s) => {
    s.player.volume = vol;
    s.config.volume = (vol * 100).toString();
  });
}

export function stepVolume(direction: 1 | -1) {
  const current = store.player.volume * 100;
  const next =
    direction > 0
      ? VOLUME_PRESETS.find((preset) => preset > current)
      : VOLUME_PRESETS.findLast((preset) => preset < current);
  setVolume((next ?? (direction > 0 ? 100 : 0)) / 100);
}

let lastAudibleVolume = store.player.volume > 0 ? store.player.volume : 1;

export function toggleMute() {
  if (store.player.volume > 0) {
    lastAudibleVolume = store.player.volume;
    audio.volume = 0;
    setStore((s) => {
      s.player.volume = 0;
    });
  } else {
    setVolume(lastAudibleVolume);
  }
}

createRoot(() => {
  applyPanelRatio(store.config.panelRatio || "2:5");

  // Auto-persist config (debounced to avoid spamming writes during volume drag)
  // and flush any pending write before the page hides.
  let pendingConfigJSON: string | null = null;
  let configSaveTimer: ReturnType<typeof setTimeout> | undefined;
  const flushConfig = () => {
    if (pendingConfigJSON === null) return;
    clearTimeout(configSaveTimer);
    lsSet("config", pendingConfigJSON);
    pendingConfigJSON = null;
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushConfig);
  }

  createEffect(
    () => JSON.stringify(store.config),
    (json) => {
      pendingConfigJSON = json;
      clearTimeout(configSaveTimer);
      configSaveTimer = setTimeout(flushConfig, 150);
    },
  );

  createEffect(
    () => JSON.stringify(store.drawer),
    (json) => {
      lsSet("drawer", json);
    },
  );

  let historyID: string | undefined = "";
  let historyTimeoutId = 0;
  let playCountedForTrackId = "";

  if (typeof navigator !== "undefined" && "mediaSession" in navigator)
    import("@modules/mediaSession").then((m) => m.initMediaSession());

  audio.volume = store.player.volume;

  audio.onended = () => {
    if (store.player.stream.id) removeSavedProgress(store.player.stream.id);
    cacheTrackOnFinished(store.player.stream);
    if (store.queue.list.length) playNext();
    else {
      updateParam("s");
      updateParam("t");
      setStore((s) => {
        s.player.saveProgress = false;
        s.player.playbackState = "none";
      });
      clearSponsorSegments();
      if (typeof navigator !== "undefined" && "mediaSession" in navigator)
        import("@modules/mediaSession").then((m) =>
          m.updateMediaSessionPlaybackState("none"),
        );
    }
  };

  audio.onplaying = () => {
    setStore((s) => {
      s.player.playbackState = "playing";
    });
    if (typeof navigator !== "undefined" && "mediaSession" in navigator)
      import("@modules/mediaSession").then((m) => {
        m.updateMediaSessionPlaybackState("playing");
        m.updateMediaSessionPosition();
      });

    const { stream, proxy, data } = store.player;
    const { id } = stream;

    if (
      store.config.communityShare &&
      !store.config.invidiousInstance?.trim() &&
      id &&
      !id.startsWith("nd:") &&
      proxy &&
      audio.src.startsWith(proxy) &&
      "adaptiveFormats" in data
    ) {
      import("@modules/community").then((m) =>
        m.submitCommunityStream(id, data as Invidious, audio.src),
      );
    }

    if (id && playCountedForTrackId !== id) {
      clearTimeout(historyTimeoutId);
      historyTimeoutId = setTimeout(() => {
        if (historyID === id && playCountedForTrackId !== id) {
          playCountedForTrackId = id;
          if (id.startsWith("nd:")) {
            import("@modules/navidrome/playback").then((m) =>
              m.recordNavidromePlay(store.player.stream),
            );
            return;
          }
          recordTrackPlay(store.player.stream);

          if (store.config.similarContent && store.player.isMusic)
            getRecommendations();

          if (store.config.history) {
            addToCollection("history", [store.player.stream]);
          }
        }
      }, 1e4) as unknown as number;
    }
  };

  audio.onpause = () => {
    setStore((s) => {
      s.player.playbackState = "paused";
    });
    if (typeof navigator !== "undefined" && "mediaSession" in navigator)
      import("@modules/mediaSession").then((m) => {
        m.updateMediaSessionPlaybackState("paused");
        m.updateMediaSessionPosition();
      });
    clearTimeout(historyTimeoutId);
  };
  if (typeof audio.addEventListener === "function") {
    audio.addEventListener("loadeddata", () => themer());
  }

  let isPlayable = false;
  const playableCheckerID = setInterval(() => {
    if (
      store.queue.history.length ||
      params.has("url") ||
      params.has("text") ||
      !params.has("s")
    ) {
      isPlayable = true;
      clearInterval(playableCheckerID);
    }
  }, 500);

  audio.onloadstart = () => {
    setStore((s) => {
      s.player.playbackState = "paused";
      s.player.status = "";
    });
    if (isPlayable) audio.play();

    historyID = store.player.stream.id;
    playCountedForTrackId = "";
    clearTimeout(historyTimeoutId);
    audio.playbackRate = store.player.playbackRate;
  };

  audio.onwaiting = () => {
    setStore((s) => {
      s.player.playbackState = "loading";
    });
  };

  let lastNdTick = -1;
  audio.ontimeupdate = () => {
    if (
      typeof document !== "undefined" &&
      document.activeElement?.matches('input[type="range"]')
    )
      return;

    const { lrcSync, fullDuration, isMusic } = store.player;

    // Lyrics
    if (lrcSync) lrcSync(audio.currentTime);

    const seconds = Math.floor(audio.currentTime);

    setStore((s) => {
      s.player.currentTime = seconds;
    });
    if (store.player.stream.id.startsWith("nd:")) {
      if (seconds !== lastNdTick) {
        lastNdTick = seconds;
        import("@modules/navidrome/playback").then((m) =>
          m.onNavidromeTimeUpdate(
            store.player.stream.id,
            seconds,
            fullDuration,
          ),
        );
      }
    } else {
      checkSponsorBlock(audio.currentTime);
    }

    // Artwork background pans with the progress, motion backgrounds only.
    if (
      isMusic &&
      store.config.playerBackground.endsWith("-motion") &&
      fullDuration > 0
    ) {
      const { ref } = store.nav.player;
      if (ref) {
        const { offsetHeight, offsetWidth } = ref;
        const progress = seconds / fullDuration;
        if (offsetWidth > offsetHeight) {
          const shift = Math.floor((offsetWidth - offsetHeight) * progress);
          cssVar("--player-bs", "100% auto");
          cssVar("--player-bp", `0 -${shift}px`);
        } else {
          const shift = Math.floor((offsetHeight - offsetWidth) * progress);
          cssVar("--player-bs", "auto 100%");
          cssVar("--player-bp", `-${shift}px 0`);
        }
      }
    }

    const t = params.get("t");

    if (t || store.player.saveProgress) {
      if (isMusic) {
        updateParam("t");
        if (store.player.saveProgress) {
          setStore((s) => {
            s.player.saveProgress = false;
          });
          updateParam("s");
        }
      } else if (seconds > 0 && seconds % 5 === 0) {
        const str = seconds.toString();
        if (t !== str) updateParam("t", str);
        if (store.player.stream.id) {
          setSavedProgress(store.player.stream.id, seconds);
        }
      }
    }
  };

  audio.onloadedmetadata = () => {
    const id = store.player.stream.id;
    let restored = Math.floor(audio.currentTime || 0);
    if (id && !store.player.isMusic && !params.get("t")) {
      const saved = getSavedProgress(id);
      if (
        saved &&
        saved > 0 &&
        (!audio.duration || saved < audio.duration - 2)
      ) {
        audio.currentTime = saved;
        restored = saved;
        updateParam("s", id);
        updateParam("t", String(saved));
        setStore((s) => {
          s.player.saveProgress = true;
        });
      }
    }
    setStore((s) => {
      s.player.currentTime = restored;
      s.player.fullDuration = Math.floor(audio.duration || 0);
    });

    if (typeof navigator !== "undefined" && "mediaSession" in navigator)
      import("@modules/mediaSession").then((m) =>
        m.updateMediaSessionPosition(),
      );
  };

  audio.onerror = () =>
    import("@modules/audioErrorHandler").then((mod) => mod.default(audio));
});

async function getRecommendations() {
  const currentTitle = store.player.stream.title;
  const title = encodeURIComponent(currentTitle);
  const artist = encodeURIComponent(
    store.player.stream.author?.slice(0, -8) ?? "",
  );
  try {
    const res = await fetch(
      `${store.api}/similar?title=${title}&artist=${artist}&limit=10`,
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const suggestions = await res.json();
    const { default: resolveSimilarStreams } =
      await import("@modules/resolveSimilarStreams");
    const items = await resolveSimilarStreams(suggestions);
    addToQueue(
      items.map((item) => ({
        ...item,
        context: { src: "queue", id: `Similar to ${currentTitle}` },
      })),
    );
  } catch (e) {
    setStore((s) => {
      s.snackbar = `Could not get recommendations for the track: ${(e as Error).message}`;
    });
  }
}

/**
 * Filter items based on configuration and state.
 * By default blocks duplicates in queue/history and respects duration.
 * Items with context.src === '' bypass these filters (manual user intent).
 */
function filterItemsByConfig(
  items: TrackItem[],
  options: {
    ignoreList?: TrackItem[];
  } = {},
): TrackItem[] {
  const historyIds = new Set(store.queue.history.map((i) => i.id));
  const queueIds = new Set(store.queue.list.map((i) => i.id));
  const ignoreIds = new Set(options.ignoreList?.map((i) => i.id) || []);
  const currentId = store.player.stream.id;
  const durationLimit = store.config.durationFilter
    ? parseDuration(store.config.durationFilter)
    : Infinity;

  return items.filter((item) => {
    if (!item.id) return false;

    // Manual intent override: if src is exactly '', we allow it regardless of filters.
    if (item.context?.src === "") return true;

    return (
      item.id !== currentId &&
      !queueIds.has(item.id) &&
      !historyIds.has(item.id) &&
      !ignoreIds.has(item.id) &&
      parseDuration(item.duration) < durationLimit
    );
  });
}

/**
 * Main entry point for adding items to the queue.
 */
export function addToQueue(
  items: TrackItem[],
  options: {
    replace?: boolean;
    prepend?: boolean;
  } = {},
) {
  // Items with context.src === '' bypass all config filters
  let itemsToAdd = filterItemsByConfig(items);

  setStore((s) => {
    let combined = options.replace
      ? itemsToAdd
      : options.prepend
        ? [...itemsToAdd, ...s.queue.list]
        : [...s.queue.list, ...itemsToAdd];
    if (combined.length > 1) {
      if (s.config.persistentShuffle) combined = shuffle(combined);
      if (s.config.authorGrouping) combined = groupQueueByAuthor(combined);
    }
    s.queue.list = combined;
  });
}

export function groupQueueByAuthor(list: TrackItem[]): TrackItem[] {
  if (list.length <= 1) return [...list];
  const result: TrackItem[] = [];
  const remaining = [...list];

  while (remaining.length > 0) {
    const current = remaining.shift()!;
    result.push(current);
    const currentNorm = normalizeAuthorKey(current.author);
    if (currentNorm) {
      for (let i = 0; i < remaining.length; i++) {
        if (normalizeAuthorKey(remaining[i].author) === currentNorm) {
          result.push(remaining.splice(i, 1)[0]);
          i--;
        }
      }
    }
  }
  return result;
}

export function totalQueueDuration(list: TrackItem[]): string {
  if (list.length === 0) return "";
  const totalSeconds = list.reduce(
    (acc, item) => acc + parseDuration(item.duration),
    0,
  );
  return convertSStoHHMMSS(totalSeconds);
}

let suggestionTimeout: ReturnType<typeof setTimeout> | undefined;
let lastQuery = "";
const DEBOUNCE_TIME = 400;

function cancelPendingSuggestions() {
  clearTimeout(suggestionTimeout);
  store.search.suggestions.controller.abort();
}

/**
 * Drops the dropdown for good. Aborting alone is not enough: the debounced fetch
 * may not have started yet, so a pending timer would repopulate the list after a
 * search has already been submitted.
 */
export function clearSuggestions() {
  cancelPendingSuggestions();
  lastQuery = "";
  setStore((s) => {
    s.search.suggestions.data = [];
    s.search.suggestions.index = -1;
  });
}

export function getSearchSuggestions(text: string) {
  cancelPendingSuggestions();

  if (text.length < 3) {
    setStore((s) => {
      s.search.suggestions.data = [];
    });
    lastQuery = "";
    return;
  }

  if (text === lastQuery) return;

  suggestionTimeout = setTimeout(() => {
    lastQuery = text;
    const newController = new AbortController();
    setStore((s) => {
      s.search.page = 1;
      s.search.suggestions.index = -1;
      s.search.suggestions.controller = newController;
    });

    const isMusic = ["song", "artist", "album"].includes(
      store.config.searchFilter,
    );

    import("@modules/getSearchSuggestions")
      .then((m) => m.default(text, isMusic, newController.signal))
      .then((data) => {
        // A resolved-but-aborted response can still land here, so confirm this
        // is still the active request before repopulating the dropdown.
        if (store.search.suggestions.controller !== newController) return;
        setStore((s) => {
          s.search.suggestions.data = data;
        });
      })
      .catch((e) => {
        if (e.name === "AbortError") return;
        setStore((s) => {
          s.snackbar = e.message;
          s.search.suggestions.data = [];
        });
      });
  }, DEBOUNCE_TIME);
}

let searchAbortController: AbortController | null = null;

export async function getSearchResults(
  force = false,
  queryOverride?: string,
  filterOverride?: string,
) {
  const { results, isLoading } = store.search;
  const query = (queryOverride ?? store.search.query).trim();
  const searchFilter = filterOverride ?? store.config.searchFilter;

  if (!query || ((isLoading || searchAbortController) && !force)) return;
  if (!force && results.length > 0) return;

  searchAbortController?.abort();
  const controller = new AbortController();
  searchAbortController = controller;

  setStore((s) => {
    s.search.query = query;
    s.search.isLoading = true;
  });
  clearSuggestions();
  store.search.observer.disconnect();

  const lc = query.trim().toLowerCase();

  if (
    store.config.saveRecentSearches &&
    lc &&
    !lc.includes(" ") &&
    !lc.includes(",")
  ) {
    setStore((s) => {
      const next = s.drawer.recentSearches.filter((item) => item !== lc);
      next.push(lc);
      while (next.length > 7) next.shift();
      s.drawer.recentSearches = next;
    });
  }

  updateParam("q", query);
  updateParam("f", searchFilter === "all" ? "" : searchFilter);

  try {
    const isYtmOnly = searchFilter === "album";
    const data = isYtmOnly
      ? await fetch(`/search-albums?q=${encodeURIComponent(query)}`, {
          signal: controller.signal,
        })
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json() as Promise<(YTItem | YTListItem)[]>;
          })
          .catch(() =>
            fetch(
              `${store.api}/search?q=${encodeURIComponent(query)}&f=album`,
              { signal: controller.signal },
            ).then((res) => {
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              return res.json() as Promise<(YTItem | YTListItem)[]>;
            }),
          )
      : await import("@modules/getSearchResults").then((m) =>
          m.fetchInvidiousSearch(query, searchFilter, controller.signal),
        );

    if (controller.signal.aborted) return;
    setStore((s) => {
      s.search.results = Array.isArray(data) ? data : [];
    });
  } catch (e) {
    if (controller.signal.aborted) return;
    const message = e instanceof Error ? e.message : "Search failed";
    setStore((s) => {
      s.snackbar = message;
      s.search.results = [];
    });
  } finally {
    if (!controller.signal.aborted) {
      searchAbortController = null;
      setStore((s) => {
        s.search.isLoading = false;
      });
    }
  }
}

export async function getList(
  id: string,
  type: "playlist" | "channel" | "album" | "artist",
  all?: boolean,
  fromPopstate?: boolean,
) {
  if (id.startsWith("nd:")) {
    openSubView("list");
    store.nav.list.ref?.scrollIntoView({ behavior: "smooth" });
    const { loadNavidromeList } = await import("@modules/navidrome/list");
    return loadNavidromeList(id);
  }

  const prevListId = store.list.id;
  setStore((s) => {
    s.list.hasContinuation = false;
    s.list.isLoading = true;
    s.list.id = id;
    if (type === "album") {
      s.list.type = "album";
    }
  });
  if (!fromPopstate) {
    if (!all) {
      updateParam(type, id, store.nav.active === "list" && prevListId !== id);
    }
    openSubView("list");
  }
  store.nav.list.ref?.scrollIntoView({ behavior: "smooth" });

  // Special case for saved albums
  if (
    !all &&
    (type === "album" || (type === "playlist" && id.startsWith("OLAK5uy")))
  ) {
    const libraryAlbums = getLibraryAlbums();
    const savedAlbum = libraryAlbums.find((a) => a.id === id);
    if (savedAlbum) {
      setStore((s) => {
        s.list.img = savedAlbum.img;
        s.list.id = id;
        s.list.url = id;
        s.list.type = "album";
        s.list.name = savedAlbum.name;
        s.list.author = savedAlbum.author;
        s.list.list = [];
      });
      // Continue to fetch from API to get fresh tracks
    }
  }

  try {
    const artistUrl =
      type === "artist"
        ? `https://di.scover.workers.dev/artist?id=${encodeURIComponent(id)}`
        : `${store.api}/${type}?id=${id}${all ? "&all=true" : ""}`;
    let res = await fetch(artistUrl);
    if (!res.ok && type === "artist") {
      res = await fetch(`${store.api}/artist?id=${encodeURIComponent(id)}`);
    }
    if (!res.ok) throw new Error(`Failed to fetch ${type}`);
    const data = (await res.json()) as YTListItem;

    if (data.type === "artist") {
      const artist = data as YTArtistItem;
      const contextId = "Artist - " + artist.name;
      if (Array.isArray(artist.featuredOn) && artist.featuredOn.length > 0) {
        void import("@modules/discover").then((m) =>
          m.cacheArtistFeaturedOn(id, artist.featuredOn),
        );
      }
      setStore((s) => {
        s.list.name = contextId;
        s.list.id = id;
        s.list.type = "channels";
        s.list.url = id;
        s.list.img = artist.img;
        s.list.list = (artist.items || []).map(
          (v) =>
            ({
              ...v,
              author: withTopicSuffix(v.author),
              context: { src: "channels" as const, id: contextId },
            }) as YTItem,
        );
        s.list.artistAlbums = artist.albums || [];
        s.list.artistEps = artist.eps || [];
        s.list.artistFeaturedOn = artist.featuredOn || [];
        s.list.artistRelated = artist.relatedArtists || [];
      });
    } else {
      const listData = data as YTPlaylistItem | YTChannelItem | YTAlbumItem;
      const isChannel = data.type === "channel";
      const listType = isChannel
        ? "channels"
        : data.type === "album"
          ? "album"
          : "playlists";

      const playlistImg = pickImage(
        listData.img,
        store.list.img,
        listData.items?.[0]?.id,
      );

      setStore((s) => {
        s.list.name = listData.name;
        s.list.img =
          listType === "playlists" ? playlistImg : listData.img || s.list.img;
        s.list.id = id;
        s.list.author =
          "author" in listData
            ? (listData as YTPlaylistItem | YTAlbumItem).author || ""
            : listData.name;
        s.list.type = listType;
        s.list.url = id;
        s.list.hasContinuation =
          "hasContinuation" in listData
            ? Boolean((listData as YTPlaylistItem).hasContinuation)
            : false;
        s.list.artistAlbums = [];
        s.list.artistEps = [];
        s.list.artistFeaturedOn = [];
        s.list.artistRelated = [];
        s.list.list = (listData.items || []).map(
          (v) =>
            ({
              ...v,
              author:
                data.type === "album" && !isTopicAuthor(v.author)
                  ? withTopicSuffix(v.author)
                  : v.author,
              context: { src: listType as Context, id: listData.name },
            }) as YTItem,
        );
      });
    }
  } catch (e) {
    setStore((s) => {
      s.snackbar = e instanceof Error ? e.message : "Unknown error";
    });
    resetList();
  }

  setStore((s) => {
    s.list.isLoading = false;
  });
}

export function resetList() {
  if (store.nav.active === "list") {
    openSubView("search");
  }
  store.list.observer.disconnect();

  updateParam("collection");
  updateParam("playlist");
  updateParam("channel");
  updateParam("artist");
  updateParam("album");
  setStore((s) => {
    Object.assign(s.list, createListInitialState());
  });
}

export function loadAll() {
  const { id, type } = store.list;
  if (type === "playlists") {
    getList(id, "playlist", true);
  }
}
