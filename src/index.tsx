/* @refresh reload */

import { lazy, onSettled, createSignal, Show, Switch, Match } from "solid-js";
import { render } from "@solidjs/web";
import { syncLibrary } from "@modules/library";
import { themer } from "@modules/theme";
import {
  updateLang,
  setStore,
  store,
  playNext,
  playPrev,
  stepVolume,
  toggleMute,
  params,
} from "@stores";
import { handleNavClick } from "@components/HeaderNav";
import NavBar from "@components/NavBar";
import "./styles/global.css";

const boot = () => {
  themer();
  render(() => <App />, document.body);
};

updateLang().then(boot, boot);

const views = {
  search: lazy(() => import("@features/Search")),
  discover: lazy(() => import("@features/Discover")),
  library: lazy(() => import("@features/Library")),
  navidrome: lazy(() => import("@features/Navidrome")),
  list: lazy(() => import("@features/List")),
  queue: lazy(() => import("@features/Queue")),
  player: lazy(() => import("@features/Player")),
  settings: lazy(() => import("@features/Settings")),
};

const MiniPlayer = lazy(() => import("@components/MiniPlayer"));
const ActionsMenu = lazy(() => import("@components/ActionsMenu"));
const SnackBar = lazy(() => import("@components/SnackBar"));

export default function App() {
  const [isPortrait, setIsPortrait] = createSignal(
    typeof window !== "undefined"
      ? window.matchMedia("(orientation: portrait)").matches
      : false,
  );
  const [isNarrowLandscape, setIsNarrowLandscape] = createSignal(
    typeof window !== "undefined"
      ? window.matchMedia("(orientation: landscape) and (max-width: 900px)")
          .matches
      : false,
  );

  let mainRef!: HTMLElement;
  let leftPanelRef!: HTMLDivElement;
  let rightPanelRef!: HTMLDivElement;

  onSettled(() => {
    if ("launchQueue" in window) {
      (window as any).launchQueue.setConsumer(() => {});
    }

    let scrollTimeout: number;
    let rotating = false;
    let rotateTimer: number;

    const mql = window.matchMedia("(orientation: portrait)");
    const narrowMql = window.matchMedia(
      "(orientation: landscape) and (max-width: 900px)",
    );
    const updateOrientation = (e: MediaQueryListEvent) => {
      rotating = true;
      clearTimeout(scrollTimeout);
      clearTimeout(rotateTimer);
      setIsPortrait(e.matches);

      const syncScroll = () => {
        if (!mainRef) return;
        const targetLeft =
          e.matches && !store.nav.player.state
            ? Math.max(0, mainRef.scrollWidth - mainRef.clientWidth)
            : 0;
        mainRef.scrollTo({ left: targetLeft, behavior: "instant" });
      };

      requestAnimationFrame(() => {
        syncScroll();
        requestAnimationFrame(syncScroll);
      });
      rotateTimer = window.setTimeout(() => {
        rotating = false;
      }, 300);
    };
    const updateNarrowLandscape = (e: MediaQueryListEvent) =>
      setIsNarrowLandscape(e.matches);
    mql.addEventListener("change", updateOrientation);
    narrowMql.addEventListener("change", updateNarrowLandscape);

    const checkScrollCompletion = () => {
      if (rotating || !mql.matches || !mainRef) return;
      const scrollLeft = mainRef.scrollLeft;
      const maxScroll = mainRef.scrollWidth - mainRef.clientWidth;
      if (maxScroll <= 0) return;

      // Fully scrolled to right panel (within 5px tolerance)
      if (scrollLeft >= maxScroll - 5) {
        if (store.nav.player.state) {
          setStore((s) => {
            s.nav.player.state = false;
          });
        }
      }
      // Fully scrolled to left panel (player)
      else if (scrollLeft <= 5) {
        if (!store.nav.player.state) {
          setStore((s) => {
            s.nav.player.state = true;
          });
        }
      }
    };

    const onScroll = () => {
      if (rotating || !mql.matches || !mainRef) return;
      clearTimeout(scrollTimeout);
      scrollTimeout = window.setTimeout(checkScrollCompletion, 60);
    };

    mainRef?.addEventListener("scroll", onScroll, { passive: true });
    mainRef?.addEventListener("scrollend", checkScrollCompletion, {
      passive: true,
    });

    const focusSearchInput = (attempt = 0) => {
      const searchInput =
        document.querySelector<HTMLInputElement>(".superInput");
      if (searchInput) searchInput.focus();
      else if (attempt < 10)
        requestAnimationFrame(() => focusSearchInput(attempt + 1));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }

      const activeVideo =
        store.player.isWatching && !store.player.isMusic
          ? (document.querySelector(
              ".watcher video",
            ) as HTMLVideoElement | null)
          : null;
      const media = activeVideo || store.player.audio;

      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        if (media.paused) {
          media.play().catch(() => {});
        } else {
          media.pause();
        }
      } else if (e.key === "ArrowLeft" && !e.shiftKey) {
        e.preventDefault();
        const nextTime = Math.max(0, media.currentTime - 5);
        media.currentTime = nextTime;
        if (activeVideo) store.player.audio.currentTime = nextTime;
      } else if (e.key === "ArrowRight" && !e.shiftKey) {
        e.preventDefault();
        const maxTime =
          (activeVideo && Number.isFinite(activeVideo.duration)
            ? activeVideo.duration
            : store.player.fullDuration) || Infinity;
        const nextTime = Math.min(maxTime, media.currentTime + 5);
        media.currentTime = nextTime;
        if (activeVideo) store.player.audio.currentTime = nextTime;
      } else if (
        (e.shiftKey && e.key === "ArrowRight") ||
        (e.shiftKey && (e.key === "N" || e.key === "n")) ||
        e.key === "]"
      ) {
        e.preventDefault();
        playNext();
      } else if (
        (e.shiftKey && e.key === "ArrowLeft") ||
        (e.shiftKey && (e.key === "P" || e.key === "p")) ||
        e.key === "["
      ) {
        e.preventDefault();
        playPrev();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        stepVolume(1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        stepVolume(-1);
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleMute();
      } else if (e.key === "1") {
        e.preventDefault();
        handleNavClick("queue");
      } else if (e.key === "2") {
        e.preventDefault();
        handleNavClick("search");
      } else if (e.key === "3") {
        e.preventDefault();
        handleNavClick("discover");
      } else if (e.key === "4") {
        e.preventDefault();
        handleNavClick("library");
      } else if (e.key === "5" && store.config.navidrome) {
        e.preventDefault();
        handleNavClick("navidrome");
      } else if (e.key === "/") {
        e.preventDefault();
        handleNavClick("search");
        focusSearchInput();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    void (async () => {
      await import("@modules/start.ts").then((mod) => mod.default());

      if (params.has("s") || params.has("nd")) {
        setStore((s) => {
          s.nav.player.state = true;
        });
        leftPanelRef?.scrollIntoView({ behavior: "instant" });
      } else {
        setStore((s) => {
          s.nav.player.state = false;
        });
        rightPanelRef?.scrollIntoView({ behavior: "instant" });
      }

      syncLibrary("boot");
    })();

    return () => {
      mql.removeEventListener("change", updateOrientation);
      narrowMql.removeEventListener("change", updateNarrowLandscape);
      clearTimeout(scrollTimeout);
      clearTimeout(rotateTimer);
      mainRef?.removeEventListener("scroll", onScroll);
      mainRef?.removeEventListener("scrollend", checkScrollCompletion);
      window.removeEventListener("keydown", onKeyDown);
    };
  });

  const hasActiveTrack = () =>
    Boolean(
      store.player.stream.id ||
      store.player.playbackState !== "none" ||
      params.get("s") ||
      params.get("nd"),
    );

  return (
    <>
      <main
        ref={mainRef}
        class={{
          "player-empty": !hasActiveTrack(),
          "player-closed": isPortrait() && !store.nav.player.state,
          "player-compact":
            !isPortrait() &&
            (store.config.playerCompact || isNarrowLandscape()),
        }}
      >
        <div class="left-panel" ref={leftPanelRef}>
          <views.player />
        </div>
        <div class="right-panel" ref={rightPanelRef}>
          <div class="right-panel-content">
            <Switch fallback={<views.search />}>
              <Match when={store.nav.active === "queue"}>
                <views.queue />
              </Match>
              <Match when={store.nav.active === "list"}>
                <views.list />
              </Match>
              <Match when={store.nav.active === "settings"}>
                <views.settings />
              </Match>
              <Match when={store.nav.active === "discover"}>
                <views.discover />
              </Match>
              <Match when={store.nav.active === "library"}>
                <views.library />
              </Match>
              <Match
                when={
                  store.nav.active === "navidrome" && store.config.navidrome
                }
              >
                <views.navidrome />
              </Match>
            </Switch>
          </div>

          <Show when={isPortrait()}>
            <Show
              when={
                !store.nav.player.state &&
                (store.player.playbackState !== "none" ||
                  Boolean(store.player.stream.id))
              }
            >
              <MiniPlayer />
            </Show>
            <Show
              when={
                store.nav.active !== "list" && store.nav.active !== "settings"
              }
            >
              <NavBar />
            </Show>
          </Show>
        </div>
      </main>

      <Show when={store.actionsMenu?.id}>
        <ActionsMenu />
      </Show>
      <Show when={store.snackbar}>
        <SnackBar />
      </Show>
    </>
  );
}
