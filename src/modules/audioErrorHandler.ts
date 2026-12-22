import { setStore, playerStore, setPlayerStore } from "@stores";
import { streamCache } from "./audioCache";

export default function (
  audio: HTMLAudioElement | HTMLVideoElement,
  prefetch = "",
) {
  audio.pause();
  const { proxy } = playerStore;

  if (!audio.src || audio.src === location.href) return;

  const url = new URL(audio.src);
  const isFallback = audio.src.endsWith("&fallback");
  const isAlreadyProxy =
    url.origin === proxy || audio.dataset.retried === "true";

  const id = prefetch || playerStore.stream.id;

  if (isFallback) {
    if (!playerStore.isWatching && !prefetch) {
      setStore((s) => {
        s.snackbar = "Error 403 : Unauthenticated Stream";
      });
      setPlayerStore((s) => {
        s.playbackState = "none";
      });
    }
    streamCache.remove(id);
    return;
  }

  if (!proxy || isAlreadyProxy) {
    if (!prefetch) {
      setPlayerStore((s) => {
        s.playbackState = "none";
        s.status = "Streaming Failed EA";
      });
      setStore((s) => {
        s.snackbar = "Streaming Failed EA";
      });
      console.log(audio.src);
    }
    streamCache.remove(id);
    return;
  }

  console.log("ErrorHandler: Switching to proxy " + proxy);
  const newSrc = audio.src.replace(url.origin, proxy);

  if (newSrc !== audio.src) {
    audio.dataset.retried = "true";
    audio.src = newSrc;
  } else if (!prefetch) {
    setPlayerStore((s) => {
      s.playbackState = "none";
      s.status = "Streaming Failed EB";
    });
    streamCache.remove(id);
  }
}
