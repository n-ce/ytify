import { setStore, store, t, updateParam } from "@stores";
import {
  convertSStoHHMMSS,
  generateImageUrl,
  isTopicAuthor,
  stripTopic,
} from "@utils";
import { getTracksMap, syncLibrary } from "@modules/library";
import { putTrack } from "@modules/trackStore";
import {
  getCachedOpusUrl,
  getCachedThumbnailUrl,
  streamCache,
} from "@modules/audioCache";
import { fetchSponsorSegments } from "@modules/sponsorBlock";

export function proxyHandler(
  url: string,
  prefetch?: boolean,
  forceProxy?: boolean,
) {
  if (!url) return "";

  const isVideo = Boolean(document.querySelector("video"));
  const useProxy =
    forceProxy || (isTopicAuthor(store.player.stream.author) && !isVideo);

  if (!prefetch)
    setStore((s) => {
      s.player.status = t("player_audiostreams_insert");
    });

  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return url;
  }
  const proxy = store.player.proxy;

  return useProxy && proxy && !url.includes("&fallback")
    ? url.replace(origin, proxy)
    : url;
}

export async function quickSwitch() {
  const { audio, stream, playbackState } = store.player;
  if (!stream.id) return;
  if (playbackState === "playing") audio.pause();
  const timeOfSwitch = audio.currentTime;
  await player(stream.id);
  setStore((s) => {
    s.player.currentTime = timeOfSwitch;
  });
  audio.play();
}

async function preferredStream(audioStreams: AudioStream[]) {
  if (!audioStreams.length) return undefined;
  const preferedCodec = (await store.player.supportsOpus) ? "opus" : "aac";
  const quality = store.config.quality || "medium";

  const itags = {
    worst: {
      opus: [600, 249, 251],
      aac: [599, 139, 140],
    },
    low: {
      opus: [249, 600, 251],
      aac: [139, 599, 140],
    },
    medium: {
      opus: [250, 249, 251],
      aac: [139, 140],
    },
    high: {
      opus: [251],
      aac: [140],
    },
  }[quality][preferedCodec];

  for (const itag of itags) {
    const v = audioStreams.find((v) => v.url.includes(`itag=${itag}`));
    if (v) return v;
  }

  // Fallback when preferred itags are absent: pick by sorted bitrate tier.
  if (quality === "worst" || quality === "low") return audioStreams[0];
  if (quality === "high") return audioStreams[audioStreams.length - 1];
  return audioStreams[Math.floor(audioStreams.length / 2)];
}

function handleXtags(audioStreams: AudioStream[]) {
  const isDRC = (url: string) => url.includes("drc%3D1");
  const useDRC =
    store.config.stableVolume &&
    Boolean(audioStreams.find((a) => isDRC(a.url)));
  const isOriginal = (a: { url: string }) => !a.url.includes("acont%3Ddubbed");

  return audioStreams
    .filter((a) => (useDRC ? isDRC(a.url) : !isDRC(a.url)))
    .filter(isOriginal);
}

export async function applyMetadata(data: TrackItem) {
  setStore((s) => {
    s.player.stream = data;
  });

  let music = false;
  let authorText = stripTopic(store.player.stream.author);
  if (isTopicAuthor(data.author)) {
    music = true;
  }

  setStore((s) => {
    s.player.isMusic = music;
  });

  if (music && store.player.saveProgress) {
    setStore((s) => {
      s.player.saveProgress = false;
    });
    updateParam("t");
    updateParam("s");
  }

  if (store.config.sponsorblock && data.id) {
    // fetchSponsorSegments clears previous segments and skips "- Topic" items.
    fetchSponsorSegments(data.id, data.author);
  }

  const metadataObj: MediaMetadataInit = {
    title: data.title,
    artist: authorText,
    album: store.player.context.src,
  };

  let img = generateImageUrl(data.id, "maxres", music);
  try {
    const cachedThumb = await getCachedThumbnailUrl(data.id, music);
    if (cachedThumb) img = cachedThumb;
  } catch {}

  if (store.config.loadImage) {
    setStore((s) => {
      s.player.mediaArtwork = img;
    });
    metadataObj.artwork = [
      { src: img, sizes: "96x96" },
      { src: img, sizes: "128x128" },
      { src: img, sizes: "192x192" },
      { src: img, sizes: "256x256" },
      { src: img, sizes: "384x384" },
      { src: img, sizes: "512x512" },
    ];
  }

  document.title = data.title + " - ytify";

  if ("mediaSession" in navigator) {
    const { updateMediaSessionPosition } =
      await import("@modules/mediaSession");
    updateMediaSessionPosition();
    navigator.mediaSession.metadata = new MediaMetadata(metadataObj);
  }

  // Dynamic fix for tracks with corrupted "Release - Topic" author
  const rawAuthor = data.author?.trim().toLowerCase();
  if (rawAuthor === "release - topic" || rawAuthor === "release") {
    import("@modules/metadataFixer").then(async (m) => {
      const fixed = await m.fixSingleTrack(data);
      if (fixed.author !== data.author && store.player.stream.id === data.id) {
        applyMetadata(fixed);
        const tracks = getTracksMap();
        if (tracks[data.id]) {
          const updated: TrackItem = {
            ...tracks[data.id],
            author: fixed.author,
            authorId: fixed.authorId,
            modified: Date.now(),
          };
          void putTrack(updated);
          syncLibrary("tracks", [updated]);
          setStore((s) => {
            s.libraryUpdated = (s.libraryUpdated || 0) + 1;
          });
        }
      }
    });
  }
}

async function applyAudioStreams(
  audioStreams: AudioStream[],
  prefetchNode?: HTMLAudioElement,
) {
  if (!prefetchNode)
    setStore((s) => {
      s.player.status = t("player_audiostreams_setup");
    });

  const noOfBitrates = audioStreams.length;

  if (!noOfBitrates) {
    setStore((s) => {
      s.player.status = t("player_audiostreams_null");
      s.player.playbackState = "none";
    });
    return;
  }

  const filtered = handleXtags(audioStreams);
  const stream = await preferredStream(
    filtered.length ? filtered : audioStreams,
  );
  if (!stream?.url) {
    if (!prefetchNode) {
      setStore((s) => {
        s.player.status = t("player_audiostreams_null");
        s.player.playbackState = "none";
      });
    }
    return;
  }
  const target = prefetchNode || store.player.audio;
  delete target.dataset.retried;
  target.src = proxyHandler(stream.url, Boolean(prefetchNode));
}

let trailId = "";
let trailStages: string[] = [];
let trailIv: string[] = [];

function renderTrail(): string {
  const parts = [...trailStages];
  if (trailIv.length) parts.push(`IV (${trailIv.join(" |> ")})`);
  return parts.join(" |> ");
}

export function resetStreamTrail(id: string): void {
  trailId = id;
  trailStages = [];
  trailIv = [];
}

export function pushStreamStage(id: string, stage: string): void {
  if (trailId !== id) resetStreamTrail(id);
  if (stage.startsWith("IV")) {
    if (!trailIv.includes(stage)) trailIv.push(stage);
  } else if (!trailStages.includes(stage)) {
    trailStages.push(stage);
  }
  setStore((s) => {
    s.player.status = renderTrail();
  });
}

let playerAbortController: AbortController;
export async function player(id?: string) {
  if (playerAbortController) playerAbortController.abort();

  playerAbortController = new AbortController();

  if (!id) return;

  if (id.startsWith("nd:")) {
    const { playNavidromeTrack } = await import("@modules/navidrome/playback");
    return playNavidromeTrack(id);
  }

  const enforceVideo = !store.player.isMusic && store.player.isWatching;

  if (!enforceVideo) {
    try {
      // getCachedOpusUrl is a no-op while caching is off.
      const cachedUrl = await getCachedOpusUrl(id);
      if (cachedUrl) {
        const tracks = getTracksMap();
        const track = tracks[id] || store.player.stream;
        if (track?.title) {
          await applyMetadata({
            id,
            title: track.title,
            author: track.author,
            duration: track.duration,
            authorId: track.authorId,
          });
        } else if (store.config.sponsorblock) {
          fetchSponsorSegments(id, store.player.stream.author);
        }

        delete store.player.audio.dataset.retried;
        store.player.audio.src = cachedUrl;
        setStore((s) => {
          s.player.playbackState = "playing";
          s.player.status = "";
        });
        store.player.audio.play().catch(() => {});
        return;
      }
    } catch (e) {
      console.warn(
        "[OPFS] Failed to play from cache, falling back to network",
        e,
      );
    }

    setStore((s) => {
      s.player.playbackState = "loading";
      if (trailId !== id) {
        resetStreamTrail(id);
        s.player.status = "Loading audio…";
      } else {
        s.player.status = renderTrail() || "Loading audio…";
      }
    });
  }

  if (!store.useSaavn)
    setStore((s) => {
      s.useSaavn = true;
    });
  else if (isTopicAuthor(store.player.stream.author) && !streamCache.get(id))
    return import("../modules/jioSaavn").then((mod) => mod.default());

  const getStreamData = await import("@modules/getStreamData").then(
    (mod) => mod.default,
  );
  const data = await getStreamData(id, playerAbortController.signal);

  if (data && "adaptiveFormats" in data)
    setStore((s) => {
      s.player.data = data;
      s.player.fullDuration = data.lengthSeconds;
    });
  else {
    const errorData = data as Record<"error" | "message", string>;
    const status =
      errorData.message || errorData.error || "Loading Audio Failed";
    setStore((s) => {
      s.player.playbackState = "none";
      s.player.status = status;
    });
    setStore((s) => {
      s.snackbar = status;
    });
    return;
  }

  const invidiousData = data as Invidious;

  await applyMetadata({
    id,
    title: invidiousData.title,
    author: invidiousData.author,
    duration: convertSStoHHMMSS(invidiousData.lengthSeconds),
    authorId: invidiousData.authorId,
  });

  await applyAudioStreams(
    invidiousData.adaptiveFormats
      .filter((f) => f.type.startsWith("audio"))
      .sort((a, b) => parseInt(a.bitrate) - parseInt(b.bitrate)),
  );

  if (store.config.similarContent && !enforceVideo) {
    if (invidiousData.recommendedVideos?.length) {
      import("@modules/enqueueRelatedStreams").then((mod) =>
        mod.default(invidiousData.recommendedVideos),
      );
    } else if (
      store.config.discover &&
      (invidiousData as { _fromCommunity?: boolean })._fromCommunity
    ) {
      void Promise.all([
        import("@modules/discover"),
        import("@modules/enqueueRelatedStreams"),
      ]).then(async ([discover, enqueue]) => {
        const related = await discover.fetchRelatedVideos(id);
        if (related.length > 0 && store.player.stream.id === id) {
          enqueue.default(related);
        }
      });
    }
  }
}
