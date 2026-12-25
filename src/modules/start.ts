import {
  store,
  params,
  setStore,
  getList,
  getSearchResults,
  t,
  setConfig,
} from "@stores";
import { idFromURL } from "@utils";
import {
  fetchCollection,
  cleanseLibraryData,
  seedReservedCollections,
} from "@modules/library";
import { player } from "@modules/playback";
import { getCachedTrackIds } from "@modules/audioCache";
import { initTrackStore } from "@modules/trackStore";

export default async function () {
  // Restore path and query string from 404.html redirect (/?e=...) on first load before SW takes over
  let pathname = location.pathname;
  const redirectTarget = params.get("e");
  if (redirectTarget) {
    params.delete("e");
    try {
      const redirectedUrl = new URL(redirectTarget, location.origin);
      if (redirectedUrl.origin === location.origin) {
        pathname = redirectedUrl.pathname;
        const clearedKeys = new Set<string>();
        redirectedUrl.searchParams.forEach((value, key) => {
          if (!clearedKeys.has(key)) {
            params.delete(key);
            clearedKeys.add(key);
          }
          params.append(key, value);
        });
        // store.ts computes saveProgress before start() runs, so re-sync it
        // against the restored query (matching Boolean(params.get("t"))).
        setStore((s) => {
          s.player.saveProgress = Boolean(params.get("t"));
        });
        history.replaceState(
          {},
          "",
          redirectedUrl.pathname + redirectedUrl.search,
        );
      }
    } catch {
      // Ignore malformed redirect target
    }
  }

  // Handle /s/:id, /:prefix/:slug, /album/:id, /artist/:id, /channel/:id, /playlist/:id URLs by transforming them internally
  const pathParts = pathname.split("/");
  if (pathParts.length === 3) {
    const [, type, id] = pathParts;
    if (id) {
      if (type === "s") {
        params.set("s", id);
        history.replaceState({}, "", `/?s=${id}`);
      } else if (type.length === 1 && id.length === 10) {
        const fullId = type + id;
        params.set("s", fullId);
        history.replaceState({}, "", `/?s=${fullId}`);
      } else if (["album", "artist", "channel", "playlist"].includes(type)) {
        params.set(type, id);
        history.replaceState({}, "", `/?${type}=${id}`);
      }
    }
  }

  if (!params.size) {
    setStore((s) => {
      s.nav.active = "search";
    });
  }

  if (params.has("library")) {
    setStore((s) => {
      s.nav.active = "library";
    });
  }

  const { shareAction } = store.config;

  const collection = params.get("collection");
  const shared = params.get("si");
  const channel = params.get("channel");
  const playlist = params.get("playlist");
  const artist = params.get("artist");
  const album = params.get("album");

  if (collection || shared)
    fetchCollection(collection || shared, Boolean(shared));
  else if (channel) getList(channel, "channel");
  else if (playlist) getList(playlist, "playlist");
  else if (artist) getList(artist, "artist");
  else if (album) getList(album, "album");

  const q = params.get("q");
  if (q) {
    const f = params.get("f") || "all";
    setConfig("searchFilter", f);
    setStore((s) => {
      s.search.query = q;
      s.nav.active = "search";
    });
    // Trigger search immediately with explicit params instead of relying on
    // <Input />'s onSettled reading a deferred Solid 2.0 store write.
    void getSearchResults(true, q, f);
  }

  const isPWA = idFromURL(params.get("url") || params.get("text"));
  const id = params.get("s") || isPWA;

  if (id) {
    if (isPWA && shareAction === "watch") {
      setStore((s) => {
        s.player.stream.id = id;
        s.player.isWatching = true;
      });
    } else {
      if (params.size === 1)
        setStore((s) => {
          s.nav.player.state = true;
        });
      await player(id);
      const t = params.get("t");
      if (t) {
        store.player.audio.currentTime = Number(t);
        setStore((s) => {
          s.player.currentTime = Number(t);
        });
      }
    }
  }

  document.addEventListener("click", (e) => {
    const click = e.target as HTMLElement;
    const detail = document.querySelector("details:open");

    if (!detail?.firstElementChild?.contains(click))
      detail?.removeAttribute("open");
  });

  if (import.meta.env.PROD) {
    const { registerSW } = await import("../registerSW");
    await registerSW({
      onNeedRefresh(applyUpdate) {
        setStore((s) => {
          s.snackbar = `${t("updating")}`;
        });
        setTimeout(applyUpdate, 1500);
      },
    });
  }

  await initTrackStore();
  setStore((s) => {
    s.libraryUpdated = (s.libraryUpdated || 0) + 1;
  });
  seedReservedCollections();
  cleanseLibraryData();

  // Must follow cleanseLibraryData, which can strip ids from the cached list.
  // Deletes OPFS files the cached collection no longer lists.
  getCachedTrackIds().catch(() => {});

  import("@modules/metadataFixer").then((m) => m.runMetadataFixer());

  if (store.config.dbsync) {
    import("@modules/cloudSync").then((m) => m.initSyncLifecycle());
  }
}
