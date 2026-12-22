import { lazy, Show } from "solid-js";
import { store, setStore } from "@stores";
import {
  LikeButton,
  MediaDetails,
  PlayButton,
  PlayNextButton,
} from "./MediaPartials";

const MediaArtwork = lazy(
  () => import("@components/MediaPartials/MediaArtwork"),
);

export default function () {
  return (
    <div
      class="miniplayer"
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (!target.closest("button")) {
          setStore((s) => {
            s.nav.player.state = true;
          });
          requestAnimationFrame(() => {
            const leftPanel = document.querySelector(".left-panel");
            leftPanel?.scrollIntoView({ behavior: "smooth" });
          });
        }
      }}
    >
      <progress
        value={(
          store.player.currentTime / store.player.fullDuration || 0
        ).toFixed(3)}
      ></progress>
      <Show when={store.config.loadImage}>
        <MediaArtwork />
      </Show>
      <MediaDetails />
      <PlayButton />
      <Show when={store.queue.list.length} fallback={<LikeButton />}>
        <PlayNextButton />
      </Show>
    </div>
  );
}
