import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import "./Player.css";
import { MediaDetails } from "@components/MediaPartials";
import { store, params, setStore, t, updateParam } from "@stores";
import { type PlayerBackground } from "@config";
import { cssVar } from "@modules/theme";

const MediaArtwork = lazy(
  () => import("../../components/MediaPartials/MediaArtwork"),
);
const Lyrics = lazy(() => import("./Lyrics"));
const Video = lazy(() => import("./Video"));
const Controls = lazy(() => import("./Controls"));

export default function () {
  let playerSection!: HTMLDivElement;
  let headerRef!: HTMLElement;
  const [showLyrics, setShowLyrics] = createSignal(false);

  function updateStaticBackgroundPosition() {
    if (!playerSection) return;
    const { offsetHeight, offsetWidth } = playerSection;
    if (offsetHeight === 0) {
      requestAnimationFrame(updateStaticBackgroundPosition);
      return;
    }
    const diff = offsetHeight - offsetWidth;
    const shift = Math.floor(diff / 2);
    cssVar("--player-bp", `-${shift}px 0`);
  }

  onSettled(() => {
    setStore((s) => {
      s.nav.player.ref = playerSection;
    });
    const updateStatic = () => {
      const current = background();
      if (current !== "none" && !current.endsWith("-motion")) {
        updateStaticBackgroundPosition();
      }
    };
    updateStatic();
    const ro = new ResizeObserver(updateStatic);
    ro.observe(playerSection);
    return () => ro.disconnect();
  });

  let prevSaveProgress = store.player.saveProgress;
  createEffect(
    () => ({
      saveProgress: store.player.saveProgress,
      id: store.player.stream.id,
    }),
    ({ saveProgress, id }) => {
      if (saveProgress && id) {
        if (id.startsWith("nd:")) {
          updateParam("nd", id.slice(3));
        } else {
          updateParam("s", id);
        }
      } else if (!saveProgress && prevSaveProgress) {
        if (params.has("s")) updateParam("s");
        if (params.has("nd")) updateParam("nd");
      }
      prevSaveProgress = saveProgress;
    },
  );

  onCleanup(() => {
    if (!store.player.saveProgress) {
      updateParam("s");
      updateParam("nd");
    }
  });

  // Background layers are a music-only feature, videos always stay bare.
  const background = createMemo<PlayerBackground>(() =>
    store.player.isMusic ? store.config.playerBackground : "none",
  );
  const showBg = () => background() !== "none";

  createEffect(
    () => ({ current: background(), artwork: store.player.mediaArtwork }),
    ({ current, artwork }) => {
      // Leaves --player-bg untouched while idle so nothing is painted per track.
      if (current === "none") return;
      cssVar("--player-bg", `url(${artwork})`);
      if (!current.endsWith("-motion")) {
        updateStaticBackgroundPosition();
      } else {
        cssVar("--player-bp", "0 0");
      }
    },
  );

  function getContext() {
    const { id } = store.player.context;
    return id;
  }

  return (
    <section
      id="playerSection"
      class={`bg-${background()}`}
      ref={playerSection}
    >
      <Show when={showBg()}>
        <div class="bg-image" />
        <div class="bg-pane" />
      </Show>

      <header class="topShelf" ref={headerRef}>
        <p>
          <Show when={store.player.context.src}>
            <Show
              when={store.player.context.src === "queue"}
              fallback={t("player_from", getContext())}
            >
              {getContext()}
            </Show>
          </Show>
        </p>

        <i
          aria-label={t("player_more")}
          class="ri-more-2-fill"
          id="moreBtn"
          onClick={() =>
            setStore((s) => {
              s.actionsMenu = store.player.stream;
            })
          }
        ></i>
      </header>

      <article>
        <Show when={store.player.isWatching && !store.player.isMusic}>
          <Video />
        </Show>

        <Show when={showLyrics()}>
          <Lyrics onClose={() => setShowLyrics(false)} />
        </Show>

        <Show
          when={
            (!store.player.isWatching || store.player.isMusic) &&
            store.config.loadImage &&
            !showLyrics()
          }
        >
          <MediaArtwork />
        </Show>

        <MediaDetails />

        <Show when={!store.player.isWatching || store.player.isMusic}>
          <Controls showLyrics={showLyrics} setShowLyrics={setShowLyrics} />
        </Show>
      </article>
    </section>
  );
}
