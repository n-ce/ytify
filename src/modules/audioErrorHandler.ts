import { store, setStore } from "@stores";
import { streamCache } from "./audioCache";

function formatMediaError(media: HTMLAudioElement | HTMLVideoElement): string {
  switch (media.error?.code) {
    case MediaError.MEDIA_ERR_NETWORK:
      return "Streaming Failed: Network Error";
    case MediaError.MEDIA_ERR_DECODE:
      return "Streaming Failed: Decode Error";
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return "Streaming Failed: Format Not Supported";
    default:
      return "Streaming Failed EA";
  }
}

export default async function (
  media: HTMLAudioElement | HTMLVideoElement,
  prefetch = "",
): Promise<boolean> {
  // Ignore aborted loads triggered by rapid track switches or clearing src.
  if (media.error?.code === MediaError.MEDIA_ERR_ABORTED) return false;

  const src = media.src;
  if (!src || src === location.href) return false;

  media.pause();

  const id = prefetch || store.player.stream.id;
  const { proxy } = store.player;

  // OPFS/blob URLs and Navidrome direct streams cannot be rewritten to an Invidious proxy.
  if (src.startsWith("blob:") || id.startsWith("nd:")) {
    if (!prefetch) {
      setStore((s) => {
        s.player.playbackState = "none";
        s.player.status = formatMediaError(media);
        s.snackbar = formatMediaError(media);
      });
    }
    return false;
  }

  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }

  const isFallback = src.endsWith("&fallback");
  const isAlreadyProxy =
    (Boolean(proxy) && url.origin === proxy) ||
    media.dataset.retried === "true" ||
    media.dataset.retried === "proxy";
  const isRefetched = media.dataset.retried === "refetch";

  if (isFallback) {
    if (!store.player.isWatching && !prefetch) {
      setStore((s) => {
        s.snackbar = "Error 403 : Unauthenticated Stream";
        s.player.playbackState = "none";
      });
    }
    streamCache.remove(id);
    return false;
  }

  // Stage 1: retry direct googlevideo URL through the current Invidious proxy.
  if (proxy && !isAlreadyProxy && !isRefetched) {
    const newSrc = src.replace(url.origin, proxy);
    if (newSrc !== src) {
      console.log("ErrorHandler: Switching to proxy " + proxy);
      const resumeAt = media.currentTime || 0;
      media.dataset.retried = "proxy";
      media.src = newSrc;
      if (resumeAt > 0) {
        media.addEventListener(
          "loadedmetadata",
          () => {
            if (Math.abs(media.currentTime - resumeAt) > 1) {
              media.currentTime = resumeAt;
            }
          },
          { once: true },
        );
      }
      media.play().catch(() => {});
      return true;
    }
  }

  // Stage 2: proxy failed or returned stale/403 URL -> evict cache and fail over once.
  if (!prefetch && !isRefetched && id) {
    media.dataset.retried = "refetch";
    streamCache.remove(id);
    try {
      const { default: getStreamData } = await import("./getStreamData");
      const failedOrigin = proxy || url.origin;
      const fresh = await getStreamData(
        id,
        undefined,
        failedOrigin ? [failedOrigin] : [],
      );
      if (fresh && "adaptiveFormats" in fresh && fresh.proxy !== undefined) {
        const isVideo = media.tagName === "VIDEO";
        const kind = isVideo ? "video" : "audio";
        const targetItag = url.searchParams.get("itag");
        const candidates = fresh.adaptiveFormats.filter((f) =>
          f.type.startsWith(kind),
        );
        const match =
          (targetItag &&
            candidates.find((f) => f.url.includes(`itag=${targetItag}`))) ||
          candidates[0];

        if (match?.url) {
          setStore((s) => {
            s.player.data = fresh;
          });
          const resumeAt = media.currentTime || 0;
          const nextOrigin = new URL(match.url).origin;
          media.src = fresh.proxy
            ? match.url.replace(nextOrigin, fresh.proxy)
            : match.url;
          if (resumeAt > 0) {
            media.addEventListener(
              "loadedmetadata",
              () => {
                if (Math.abs(media.currentTime - resumeAt) > 1) {
                  media.currentTime = resumeAt;
                }
              },
              { once: true },
            );
          }
          media.play().catch(() => {});
          return true;
        }
      }
    } catch (e) {
      console.warn("ErrorHandler: Failover refetch failed", e);
    }
  }

  if (!prefetch) {
    const message = formatMediaError(media);
    setStore((s) => {
      s.player.playbackState = "none";
      s.player.status = message;
      s.snackbar = message;
    });
    console.warn("ErrorHandler: Terminal failure", src, media.error);
  }
  streamCache.remove(id);
  return false;
}
