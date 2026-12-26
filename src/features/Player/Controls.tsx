import {
  LikeButton,
  PlayButton,
  PlayNextButton,
} from "@components/MediaPartials";
import { store, setStore, playPrev, setVolume, updateParam, t } from "@stores";
import { VOLUME_PRESETS } from "@config";
import {
  convertSStoHHMMSS,
  setSavedProgress,
  removeSavedProgress,
} from "@utils";
import { Accessor, For, onSettled, Setter, Show } from "solid-js";

export default function (_: {
  showLyrics: Accessor<boolean>;
  setShowLyrics: Setter<boolean>;
}) {
  let slider!: HTMLInputElement;

  onSettled(() => {
    const stop = (e: Event) => e.stopPropagation();
    ["touchstart", "touchmove", "touchend"].forEach((type) => {
      slider.addEventListener(type, stop);
    });
    return () => {
      ["touchstart", "touchmove", "touchend"].forEach((type) => {
        slider.removeEventListener(type, stop);
      });
    };
  });

  function updatePositionState() {
    if ("mediaSession" in navigator)
      import("@modules/mediaSession").then((m) =>
        m.updateMediaSessionPosition(),
      );
  }

  return (
    <>
      <span class="slider">
        <input
          type="range"
          value={store.player.currentTime}
          max={store.player.fullDuration}
          ref={slider}
          onChange={(e) => {
            store.player.audio.currentTime = parseInt(e.target.value);
          }}
          onPointerUp={() => slider.blur()}
          onPointerCancel={() => slider.blur()}
        />
        <div>
          <p id="currentDuration">
            {convertSStoHHMMSS(store.player.currentTime)}
          </p>
          <p id="fullDuration">
            {convertSStoHHMMSS(store.player.fullDuration)}
          </p>
        </div>
      </span>

      <div class="mainShelf">
        <Show when={store.queue.history.length}>
          <button
            aria-label={t("player_play_previous")}
            class="ri-skip-back-fill"
            id="playPrevButton"
            onClick={playPrev}
          ></button>
        </Show>

        <button
          aria-label={t("player_seek_backward")}
          class="ri-replay-15-line"
          id="seekBwdButton"
          onClick={() => {
            store.player.audio.currentTime -= 15;
          }}
        ></button>

        <PlayButton />

        <button
          aria-label={t("player_seek_forward")}
          class="ri-forward-15-line"
          id="seekFwdButton"
          onClick={() => {
            store.player.audio.currentTime += 15;
          }}
        ></button>
        <Show when={store.queue.list.length}>
          <PlayNextButton />
        </Show>
      </div>

      <div class="bottomShelf">
        <select
          id="playSpeed"
          value={store.player.playbackRate.toFixed(2)}
          onChange={(e) => {
            const ref = e.target;
            const speed = parseFloat(ref.value);
            store.player.audio.playbackRate = speed;
            setStore((s) => {
              s.player.playbackRate = speed;
            });
            updatePositionState();
            ref.blur();
          }}
        >
          <option value="0.25">0.25x</option>
          <option value="0.33">0.33x</option>
          <option value="0.50">0.50x</option>
          <option value="0.75">0.75x</option>
          <option value="0.87">0.87x</option>
          <option value="1.00">1.00x</option>
          <option value="1.25">1.25x</option>
          <option value="1.50">1.50x</option>
          <option value="1.75">1.75x</option>
          <option value="2.00">2.00x</option>
          <option value="2.50">2.50x</option>
          <option value="3.00">3.00x</option>
          <option value="3.50">3.50x</option>
          <option value="4.00">4.00x</option>
        </select>

        <Show when={store.player.isMusic}>
          <i
            aria-label={t("player_lyrics")}
            class={[
              "ri-music-2-line",
              {
                on: _.showLyrics(),
              },
            ]}
            onClick={() => _.setShowLyrics(!_.showLyrics())}
          ></i>
        </Show>

        <LikeButton />

        <i
          aria-label={t("player_loop")}
          class={["ri-repeat-fill", { on: store.player.loop }]}
          onClick={() => {
            const newLoopState = !store.player.loop;
            store.player.audio.loop = newLoopState;
            setStore((s) => {
              s.player.loop = newLoopState;
            });
          }}
        ></i>
        <Show when={!store.player.isMusic}>
          <i
            aria-label={t("actions_menu_watch_video")}
            class="ri-video-line"
            onClick={() =>
              setStore((s) => {
                s.player.isWatching = true;
              })
            }
          ></i>

          <i
            aria-label={t("player_save_progress")}
            class={`ri-signpost-${store.player.saveProgress ? "fill" : "line"}`}
            onClick={() => {
              const id = store.player.stream.id;
              if (store.player.saveProgress) {
                setStore((s) => {
                  s.player.saveProgress = false;
                });
                updateParam("t");
                updateParam("s");
                if (id) removeSavedProgress(id);
              } else {
                setStore((s) => {
                  s.player.saveProgress = true;
                });
                if (id) {
                  updateParam("s", id);
                  setSavedProgress(id, store.player.currentTime);
                }
                updateParam("t", store.player.currentTime.toString());
              }
            }}
          ></i>
        </Show>

        <select
          id="volumeChanger"
          value={store.player.volume}
          onChange={(e) => {
            setVolume(parseFloat(e.target.value));
            e.target.blur();
          }}
        >
          <For each={VOLUME_PRESETS}>
            {(preset) => <option value={preset / 100}>{preset}%</option>}
          </For>
        </select>
      </div>
    </>
  );
}
