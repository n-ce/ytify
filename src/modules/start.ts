import {
  store,
  params,
  setStore,
  getList,
  getSearchResults,
  t,
  setConfig,
  updateParam,
} from "@stores";
import { idFromURL, getSavedProgress } from "@utils";
import {
  fetchCollection,
  cleanseLibraryData,
  seedReservedCollections,
} from "@modules/library";
import { player } from "@modules/playback";
import { getCachedTrackIds } from "@modules/audioCache";
import { initTrackStore } from "@modules/trackStore";

export default async function () {
  // Handle /s/:id, /album/:id, /artist/:id, /channel/:id, /playlist/:id URLs by transforming them internally
  const pathParts = location.pathname.split("/");
  if (pathParts.length === 3) {
    const [, type, id] = pathParts;
    if (id) {
      if (type === "s") {
        params.set("s", id);
        history.replaceState(
          history.state || {},
          "",
          `/?${params.toString()}${location.hash}`,
        );
      } else if (["album", "artist", "channel", "playlist"].includes(type)) {
        params.set(type, id);
        history.replaceState(
          history.state || {},
          "",
          `/?${params.toString()}${location.hash}`,
        );
      }
    }
  }

  if (!params.size) {
    setStore((s) => {
      s.nav.active = "search";
    });
  }

  if (params.has("discover")) {
    setStore((s) => {
      s.nav.active = "discover";
    });
  } else if (params.has("library")) {
    setStore((s) => {
      s.nav.active = "library";
    });
  } else if (params.has("navidrome") && store.config.navidrome) {
    setStore((s) => {
      s.nav.active = "navidrome";
    });
  }

  const { shareAction } = store.config;

  const collection = params.get("collection");
  const shared = params.get("si");
  const channel = params.get("channel");
  const playlist = params.get("playlist");
  const artist = params.get("artist");
  const album = params.get("album");

  if (shared) {
    fetchCollection(shared, true);
  } else if (collection) {
    await initTrackStore();
    setStore((s) => {
      s.libraryUpdated = (s.libraryUpdated || 0) + 1;
    });
    fetchCollection(collection, false);
  } else if (channel) getList(channel, "channel");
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

  const ndParam = params.get("nd");
  if (ndParam && store.config.navidrome) {
    if (params.size === 1)
      setStore((s) => {
        s.nav.player.state = true;
      });
    await player(`nd:${ndParam}`);
  } else {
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
        const tParam = params.get("t");
        const resumeAt = tParam ? Number(tParam) : getSavedProgress(id);
        if (resumeAt && resumeAt > 0) {
          store.player.audio.currentTime = resumeAt;
          setStore((s) => {
            s.player.currentTime = resumeAt;
            s.player.saveProgress = true;
          });
          if (!tParam) updateParam("t", String(resumeAt));
        }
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

  if (!collection || shared) {
    await initTrackStore();
    setStore((s) => {
      s.libraryUpdated = (s.libraryUpdated || 0) + 1;
    });
  }
  seedReservedCollections();
  cleanseLibraryData();

  // Must follow cleanseLibraryData, which can strip ids from the cached list.
  // Deletes OPFS files the cached collection no longer lists.
  getCachedTrackIds().catch(() => {});

  import("@modules/metadataFixer").then((m) => m.runMetadataFixer());

  if (store.config.dbsync) {
    import("@modules/cloudSync").then((m) => m.initSyncLifecycle());
  }

  if (store.config.discover) {
    import("@modules/discover").then((m) => m.flushPendingRelatedEdges());
  }
}
