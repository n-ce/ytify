import { store, playNext, playPrev } from "@stores";

export function initMediaSession() {
  if (!("mediaSession" in navigator)) return;

  const msn = navigator.mediaSession;

  msn.setActionHandler("play", () => {
    store.player.audio.play();
  });

  msn.setActionHandler("pause", () => {
    store.player.audio.pause();
  });

  msn.setActionHandler("seekbackward", (details) => {
    const skipTime = details.seekOffset || 15;
    store.player.audio.currentTime = Math.max(
      store.player.audio.currentTime - skipTime,
      0,
    );
  });

  msn.setActionHandler("seekforward", (details) => {
    const skipTime = details.seekOffset || 15;
    store.player.audio.currentTime = Math.min(
      store.player.audio.currentTime + skipTime,
      store.player.audio.duration,
    );
  });

  msn.setActionHandler("previoustrack", () => {
    if (store.queue.history.length) {
      playPrev();
    }
  });

  msn.setActionHandler("nexttrack", () => {
    if (store.queue.list.length) {
      playNext();
    }
  });

  msn.setActionHandler("stop", () => {
    store.player.audio.pause();
    store.player.audio.currentTime = 0;
  });

  msn.setActionHandler("seekto", (details) => {
    if (details.seekTime !== undefined) {
      store.player.audio.currentTime = details.seekTime;
    }
  });
}

export function updateMediaSessionPosition() {
  if (
    !("mediaSession" in navigator) ||
    !("setPositionState" in navigator.mediaSession)
  )
    return;

  const { audio } = store.player;
  if (!isNaN(audio.duration) && audio.duration > 0) {
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: audio.currentTime,
      });
    } catch (e) {
      console.error("Error updating media session position state:", e);
    }
  }
}

export function updateMediaSessionPlaybackState(
  state: "playing" | "paused" | "none",
) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.playbackState =
    state === "none" ? "none" : state === "playing" ? "playing" : "paused";
}
