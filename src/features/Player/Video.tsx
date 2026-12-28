import { createSignal, For, createEffect, onCleanup, Show } from "solid-js";
import { generateImageUrl } from "@utils";
import { store, setStore, setConfig, playNext, t } from "@stores";
import { proxyHandler } from "@modules/playback";

type CaptionTrack = {
  url: string;
  label: string;
  language_code: string;
};

type FitMode = "contain" | "cover";

function resolveCaptionUrl(rawUrl: string, proxy: string): string | null {
  if (!rawUrl) return null;
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (!proxy) return null;
  return `${proxy}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
}

export default function () {
  const [data, setData] = createSignal({
    video: [] as [string, string][],
    captions: [] as CaptionTrack[],
  });
  const [selectedUrl, setSelectedUrl] = createSignal("");
  const [selectedCaption, setSelectedCaption] = createSignal("");
  const [fitMode, setFitMode] = createSignal<FitMode>("contain");
  const [isFullscreen, setIsFullscreen] = createSignal(false);
  let watcher!: HTMLDivElement;
  let video!: HTMLVideoElement;

  const qualityLabel = () =>
    store.config.watchMode ||
    { worst: "144p", low: "240p", medium: "360p", high: "720p" }[
      store.config.quality
    ] ||
    "360p";

  function syncTextTracks(captionUrl: string) {
    if (!video) return;
    const trackEls = video.querySelectorAll("track");
    trackEls.forEach((el) => {
      const matches = Boolean(
        captionUrl && el.getAttribute("src") === captionUrl,
      );
      el.track.mode = matches ? "showing" : "disabled";
    });
  }

  function toggleFullscreen() {
    if (document.fullscreenElement === watcher) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (watcher?.requestFullscreen) {
      watcher.requestFullscreen().catch(() => {});
      return;
    }
    const webkitVideo = video as HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
    };
    webkitVideo?.webkitEnterFullscreen?.();
  }

  const onFullscreenChange = () => {
    setIsFullscreen(document.fullscreenElement === watcher);
  };

  const onVisibilityChange = () => {
    if (document.hidden || !video || !store.player.isWatching) return;
    const audio = store.player.audio;
    if (Math.abs(video.currentTime - audio.currentTime) > 0.25) {
      video.currentTime = audio.currentTime;
    }
    if (!audio.paused && video.paused) {
      video.play().catch(() => {});
    }
  };

  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  onCleanup(() => {
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });

  createEffect(
    () => selectedCaption(),
    (captionUrl) => {
      syncTextTracks(captionUrl);
    },
  );

  createEffect(
    () => store.player.stream.id,
    (id) => {
      if (!id) return;
      store.player.audio.pause();

      void (async () => {
        const supportsAv1 =
          "mediaCapabilities" in navigator
            ? await navigator.mediaCapabilities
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
                .then((result) => result.supported)
                .catch(() => false)
            : false;

        const raw = store.player.data as Invidious | undefined;
        const formats = Array.isArray(raw?.adaptiveFormats)
          ? raw.adaptiveFormats
          : [];

        const hasAv1 =
          supportsAv1 && formats.some((v) => v.type?.includes("av01"));
        const hasVp9 = formats.some((v) => v.type?.includes("vp9"));

        const videoFormats: [string, string][] = formats
          .filter((f) => {
            if (!f.type?.startsWith("video") || !f.url) return false;
            if (hasAv1) return f.type.includes("av01");
            if (hasVp9) return f.type.includes("vp9");
            return f.type.includes("avc1");
          })
          .map((f) => [f.resolution || f.quality || "auto", f.url]);

        const fallbackFormats: [string, string][] = videoFormats.length
          ? videoFormats
          : formats
              .filter((f) => f.type?.startsWith("video") && f.url)
              .map((f) => [f.resolution || f.quality || "auto", f.url]);

        const proxy = raw?.proxy || store.player.proxy || "";
        const rawCaptions = Array.isArray(raw?.captions) ? raw.captions : [];
        const captions: CaptionTrack[] = rawCaptions
          .map((c) => {
            const url = resolveCaptionUrl(c.url, proxy);
            if (!url) return null;
            const code =
              c.language_code ||
              (c as { languageCode?: string }).languageCode ||
              "";
            return {
              url,
              label: c.label || code || "Subtitles",
              language_code: code,
            };
          })
          .filter((c): c is CaptionTrack => c !== null);

        setData({ video: fallbackFormats, captions });

        // Reset active subtitle if the new video doesn't carry the chosen track.
        const currentCaption = selectedCaption();
        if (currentCaption && !captions.some((c) => c.url === currentCaption)) {
          setSelectedCaption("");
        }

        const targetQ = qualityLabel();
        const initial =
          fallbackFormats.find((f) => f[0] === targetQ) || fallbackFormats[0];

        if (video.src) {
          video.pause();
          video.removeAttribute("src");
          video.load();
        }
        delete video.dataset.retried;

        if (initial) {
          const audio = store.player.audio;
          if (audio.preload !== "auto") audio.preload = "auto";
          setSelectedUrl(initial[1]);
          video.src = proxyHandler(initial[1], true);
          // Warm audio buffer concurrently so it starts immediately with video.
          if (audio.src && audio.paused && audio.readyState < 2) {
            audio.load();
          }
        } else {
          setSelectedUrl("");
        }
      })();
    },
  );

  function close() {
    if (document.fullscreenElement === watcher) {
      document.exitFullscreen().catch(() => {});
    }
    video.pause();
    setStore((s) => {
      s.player.status = "";
      s.player.isWatching = false;
    });
  }

  return (
    <div class="watcher" ref={watcher}>
      <video
        ref={video}
        data-fit={fitMode()}
        controls
        preload="auto"
        crossorigin="anonymous"
        poster={generateImageUrl(store.player.stream.id, "mq")}
        onPlay={() => {
          const audio = store.player.audio;
          if (Math.abs(video.currentTime - audio.currentTime) > 0.15) {
            video.currentTime = audio.currentTime;
          }
          if (audio.paused) audio.play().catch(() => {});
        }}
        onPause={() => {
          // Keep audio playing when the browser suspends video in a hidden tab.
          if (document.hidden) return;
          const audio = store.player.audio;
          if (store.player.isWatching) audio.pause();
          if (Math.abs(audio.currentTime - video.currentTime) > 0.15) {
            audio.currentTime = video.currentTime;
          }
        }}
        onEnded={() => {
          if (!store.queue.list.length) close();
          playNext();
        }}
        onWaiting={() => {
          // Avoid stalling audio during initial startup before video has rendered a frame.
          if (video.readyState >= 2 && !store.player.audio.paused) {
            store.player.audio.pause();
          }
        }}
        onTimeUpdate={() => {
          const audio = store.player.audio;
          if (video.paused || video.seeking || audio.paused) return;
          const diff = audio.currentTime - video.currentTime;
          const vpr = video.playbackRate;
          if (Math.abs(diff) < 0.08) {
            if (audio.playbackRate !== vpr) audio.playbackRate = vpr;
            return;
          }
          if (Math.abs(diff) > 0.75) {
            audio.currentTime = video.currentTime;
            audio.playbackRate = vpr;
            return;
          }
          const npr = Math.max(
            vpr * 0.9,
            Math.min(vpr * 1.1, vpr - diff * 0.5),
          );
          const rpr = Math.round(npr * 100) / 100;
          if (rpr !== audio.playbackRate) audio.playbackRate = rpr;
        }}
        onLoadedMetadata={() => {
          const targetTime = store.player.audio.currentTime || 0;
          if (targetTime > 0.15) video.currentTime = targetTime;
          syncTextTracks(selectedCaption());
          video.play().catch(() => {});
        }}
        onCanPlay={() => {
          const audio = store.player.audio;
          if (!video.paused && audio.paused) {
            audio.play().catch(() => {});
          }
        }}
        onPlaying={() => {
          const audio = store.player.audio;
          if (Math.abs(audio.currentTime - video.currentTime) > 0.25) {
            audio.currentTime = video.currentTime;
          }
          if (audio.paused) {
            audio.play().catch(() => {});
          }
        }}
        onSeeked={() => {
          store.player.audio.currentTime = video.currentTime;
        }}
        onRateChange={() => {
          store.player.audio.playbackRate = video.playbackRate;
        }}
        onError={async () => {
          let oldOrigin = "";
          try {
            if (video.src && video.src !== location.href) {
              oldOrigin = new URL(video.src).origin;
            }
          } catch {
            return;
          }
          const { default: audioErrorHandler } =
            await import("@modules/audioErrorHandler");
          const retried = await audioErrorHandler(video);
          if (retried && oldOrigin) {
            const { proxy, audio } = store.player;
            if (
              proxy &&
              audio.src &&
              !audio.src.startsWith("blob:") &&
              audio.src.startsWith(oldOrigin)
            ) {
              audio.src = audio.src.replace(oldOrigin, proxy);
            }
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
                default={selectedCaption() === v.url}
                onError={() => {
                  console.warn("Caption track failed to load:", v.label, v.url);
                }}
              />
            )}
          </For>
        </Show>
      </video>

      <div class="watcher-controls">
        <button onClick={close}>{t("close")}</button>

        <select
          value={selectedUrl()}
          onChange={(e) => {
            const nextUrl = e.currentTarget.value;
            if (!nextUrl) return;
            setSelectedUrl(nextUrl);
            delete video.dataset.retried;
            video.src = proxyHandler(nextUrl, true);
            video.currentTime = store.player.audio.currentTime || 0;
            const label = e.currentTarget.selectedOptions[0]?.textContent;
            if (label && store.config.watchMode) setConfig("watchMode", label);
          }}
        >
          <option value="">{t("player_video_resolution")}</option>
          <For each={data().video}>
            {(f) => <option value={f[1]}>{f[0]}</option>}
          </For>
        </select>

        <Show when={data().captions.length}>
          <select
            aria-label="Subtitles"
            value={selectedCaption()}
            onChange={(e) => {
              setSelectedCaption(e.currentTarget.value);
            }}
          >
            <option value="">CC Off</option>
            <For each={data().captions}>
              {(c) => <option value={c.url}>{c.label}</option>}
            </For>
          </select>
        </Show>

        <button
          aria-label={fitMode() === "cover" ? "Fit video" : "Fill video"}
          onClick={() =>
            setFitMode((m) => (m === "cover" ? "contain" : "cover"))
          }
        >
          {fitMode() === "cover" ? "Fit" : "Fill"}
        </button>

        <button
          aria-label={isFullscreen() ? "Exit fullscreen" : "Fullscreen"}
          onClick={toggleFullscreen}
        >
          {isFullscreen() ? "Exit" : "Full"}
        </button>
      </div>
    </div>
  );
}
