import { createSignal, For, createEffect, Show } from "solid-js";
import { generateImageUrl } from "@utils";
import { store, setStore, setConfig, playNext, t } from "@stores";
import { proxyHandler } from "@modules/playback";

export default function () {
  const [data, setData] = createSignal({
    video: [] as string[][],
    captions: [] as Invidious["captions"],
  });
  let video!: HTMLVideoElement;
  let selector!: HTMLSelectElement;

  const savedQ =
    store.config.watchMode ||
    { worst: "144p", low: "240", medium: "360p", high: "720p" }[store.config.quality];

  createEffect(
    () => store.player.stream.id,
    (id) => {
      if (!id) return;
      store.player.audio.pause();

      void (async () => {
        const supportsAv1 = await navigator.mediaCapabilities
          .decodingInfo({
            type: "file",
            video: {
              contentType: 'video/mp4; codecs="av01.0.00M.08"',
              bitrate: 1e7,
              framerate: 22,
              height: 720,
              width: 1280,
            },
          })
          .then((result) => result.supported);

        const raw = store.player.data as Invidious;

        const hasAv1 =
          raw.adaptiveFormats.filter((v) => v.type?.includes("av01")).length ===
          4
            ? raw.adaptiveFormats.find((v) => v.type?.includes("av01"))?.url
            : false;
        const hasVp9 = raw.adaptiveFormats.find((v) =>
          v.type?.includes("vp9"),
        )?.url;

        video.currentTime = store.player.audio.currentTime;
        setData({
          video: raw.adaptiveFormats
            .filter((f) => {
              if (!f.type.startsWith("video")) return false;
              const av1 = hasAv1 && supportsAv1 && f.type?.includes("av01");
              if (av1) return true;
              const vp9 = !hasAv1 && f.type?.includes("vp9");
              if (vp9) return true;
              const avc = !hasVp9 && f.type?.includes("avc1");
              if (avc) return true;
              return false;
            })
            .map((f) => [f.resolution || f.quality, f.url]),
          captions: raw.captions.map((c) => ({
            ...c,
            url: store.player.proxy + c.url,
          })),
        });

        if (video.src) {
          video.src = "";
          video.pause();
        }
        delete video.dataset.retried;
        if (savedQ) video.src = proxyHandler(selector.value, true);
      })();
    },
  );

  function close() {
    video.pause();
    setStore((s) => {
      s.player.status = "";
      s.player.isWatching = false;
    });
  }

  return (
    <div class="watcher">
      <video
        ref={video}
        controls
        crossorigin="anonymous"
        poster={generateImageUrl(store.player.stream.id, "mq")}
        onPlay={() => {
          video.currentTime = store.player.audio.currentTime;
          store.player.audio.play();
        }}
        onPause={() => {
          if (store.player.isWatching) store.player.audio.pause();
          store.player.audio.currentTime = video.currentTime;
        }}
        onEnded={() => {
          if (!store.queue.list.length) {
            close();
            playNext();
          }
        }}
        onWaiting={() => {
          if (!store.player.audio.paused) store.player.audio.pause();
        }}
        onTimeUpdate={() => {
          const diff = store.player.audio.currentTime - video.currentTime;
          const vpr = video.playbackRate;
          const npr = vpr - diff;
          if (npr < 0) return;
          const rpr = Math.round(npr * 100) / 100;
          if (rpr !== store.player.audio.playbackRate)
            store.player.audio.playbackRate = rpr;
        }}
        onLoadStart={() => {
          video.currentTime = store.player.audio.currentTime;
          video.play();
        }}
        onPlaying={() => {
          if (store.player.audio.paused) store.player.audio.play();
        }}
        onSeeked={() => {
          store.player.audio.currentTime = video.currentTime;
        }}
        onRateChange={() => {
          store.player.audio.playbackRate = video.playbackRate;
        }}
        onError={async () => {
          const oldOrigin = new URL(video.src).origin;
          const { default: audioErrorHandler } =
            await import("@modules/audioErrorHandler");
          audioErrorHandler(video);
          if (video.dataset.retried) {
            const { proxy, audio } = store.player;
            audio.src = audio.src.replace(oldOrigin, proxy);
          }
        }}
      >
        <Show when={data().captions.length}>
          <For each={data().captions}>
            {(v) => (
              <track
                kind="subtitles"
                src={v.url}
                srclang={v.language_code}
                label={v.label}
              ></track>
            )}
          </For>
        </Show>
      </video>

      <div>
        <button onClick={close}>{t("close")}</button>

        <select
          ref={selector}
          onChange={(_) => {
            video.src = proxyHandler(_.target.value, true);
            video.currentTime = store.player.audio.currentTime;
            if (store.config.watchMode)
              setConfig(
                "watchMode",
                _.target.selectedOptions[0].textContent as string,
              );
          }}
        >
          <option>{t("player_video_resolution")}</option>
          <For each={data().video}>
            {(f) => (
              <option value={f[1]} selected={f[0] === savedQ}>
                {f[0]}
              </option>
            )}
          </For>
        </select>
      </div>
    </div>
  );
}
