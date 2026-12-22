import {
  playerStore,
  setPlayerStore,
  setStore,
  store,
  t,
  updateParam,
} from "@stores";
import { config } from "@config";
import {
  convertSStoHHMMSS,
  generateImageUrl,
  isTopicAuthor,
  stripTopic,
} from "@utils";
import { getTracksMap, saveTracksMap } from "@modules/library";
import {
  getCachedOpusUrl,
  getCachedThumbnailUrl,
  streamCache,
} from "@modules/audioCache";
import { fetchSponsorSegments } from "@modules/sponsorBlock";

export function proxyHandler(url: string, prefetch?: boolean) {
  const isVideo = Boolean(document.querySelector("video"));
  const useProxy = isTopicAuthor(playerStore.stream.author) && !isVideo;

  if (!prefetch)
    setPlayerStore((s) => {
      s.status = t("player_audiostreams_insert");
    });

  const link = new URL(url);
  const origin = link.origin;
  const proxy = playerStore.proxy;

  return useProxy && proxy && !url.includes("&fallback")
    ? url.replace(origin, proxy)
    : url;
}

export async function quickSwitch() {
  const { audio, stream, playbackState } = playerStore;
  if (!stream.id) return;
  if (playbackState === "playing") audio.pause();
  const timeOfSwitch = audio.currentTime;
  await player(stream.id);
  setPlayerStore((s) => {
    s.currentTime = timeOfSwitch;
  });
  audio.play();
}

async function preferredStream(audioStreams: AudioStream[]) {
  const preferedCodec = (await playerStore.supportsOpus) ? "opus" : "aac";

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
  }[config.quality || "medium"][preferedCodec];
  let stream!: AudioStream;
  for (const itag of itags) {
    if (stream?.url) continue;
    const v = audioStreams.find((v) => v.url.includes(`itag=${itag}`));
    if (v) stream = v;
  }

  return stream;
}

function handleXtags(audioStreams: AudioStream[]) {
  const isDRC = (url: string) => url.includes("drc%3D1");
  const useDRC =
    config.stableVolume && Boolean(audioStreams.find((a) => isDRC(a.url)));
  const isOriginal = (a: { url: string }) => !a.url.includes("acont%3Ddubbed");

  return audioStreams
    .filter((a) => (useDRC ? isDRC(a.url) : !isDRC(a.url)))
    .filter(isOriginal);
}

export async function applyMetadata(data: TrackItem) {
  setPlayerStore((s) => {
    s.stream = data;
  });

  let music = false;
  let authorText = stripTopic(playerStore.stream.author);
  if (isTopicAuthor(data.author)) {
    music = true;
  }

  setPlayerStore((s) => {
    s.isMusic = music;
  });

  if (music && playerStore.saveProgress) {
    setPlayerStore((s) => {
      s.saveProgress = false;
    });
    updateParam("t");
    updateParam("s");
  }

  if (config.sponsorblock && data.id) {
    // fetchSponsorSegments clears previous segments and skips "- Topic" items.
    fetchSponsorSegments(data.id, data.author);
  }

  const metadataObj: MediaMetadataInit = {
    title: data.title,
    artist: authorText,
    album: playerStore.context.src,
  };

  let img = generateImageUrl(data.id, "maxres", music);
  try {
    const cachedThumb = await getCachedThumbnailUrl(data.id, music);
    if (cachedThumb) img = cachedThumb;
  } catch {}

  if (config.loadImage) {
    setPlayerStore((s) => {
      s.mediaArtwork = img;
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
      if (fixed.author !== data.author && playerStore.stream.id === data.id) {
        applyMetadata(fixed);
        const tracks = getTracksMap();
        if (tracks[data.id]) {
          tracks[data.id].author = fixed.author;
          tracks[data.id].authorId = fixed.authorId;
          tracks[data.id].modified = Date.now();
          saveTracksMap(tracks);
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
    setPlayerStore((s) => {
      s.status = t("player_audiostreams_setup");
    });

  const noOfBitrates = audioStreams.length;

  if (!noOfBitrates) {
    setPlayerStore((s) => {
      s.status = t("player_audiostreams_null");
      s.playbackState = "none";
    });
    return;
  }

  const stream = await preferredStream(handleXtags(audioStreams));
  const target = prefetchNode || playerStore.audio;
  delete target.dataset.retried;
  target.src = proxyHandler(stream.url, Boolean(prefetchNode));
}

let playerAbortController: AbortController;
export async function player(id?: string) {
  if (playerAbortController) playerAbortController.abort();

  playerAbortController = new AbortController();

  if (!id) return;

  const enforceVideo = !playerStore.isMusic && playerStore.isWatching;

  if (!enforceVideo) {
    try {
      // getCachedOpusUrl is a no-op while caching is off.
      const cachedUrl = await getCachedOpusUrl(id);
      if (cachedUrl) {
        const tracks = getTracksMap();
        const track = tracks[id] || playerStore.stream;
        if (track?.title) {
          await applyMetadata({
            id,
            title: track.title,
            author: track.author,
            duration: track.duration,
            authorId: track.authorId,
          });
        } else if (config.sponsorblock) {
          fetchSponsorSegments(id, playerStore.stream.author);
        }

        delete playerStore.audio.dataset.retried;
        playerStore.audio.src = cachedUrl;
        setPlayerStore((s) => {
          s.playbackState = "playing";
          s.status = "";
        });
        playerStore.audio.play().catch(() => {});
        return;
      }
    } catch (e) {
      console.warn(
        "[OPFS] Failed to play from cache, falling back to network",
        e,
      );
    }

    setPlayerStore((s) => {
      s.playbackState = "loading";
      s.status = "Loading Audio...";
    });
  }

  if (!store.useSaavn)
    setStore((s) => {
      s.useSaavn = true;
    });
  else if (isTopicAuthor(playerStore.stream.author) && !streamCache.get(id))
    return import("../modules/jioSaavn").then((mod) => mod.default());

  const getStreamData = await import("@modules/getStreamData").then(
    (mod) => mod.default,
  );
  const data = await getStreamData(id, playerAbortController.signal);

  if (data && "adaptiveFormats" in data)
    setPlayerStore((s) => {
      s.data = data;
      s.fullDuration = data.lengthSeconds;
    });
  else {
    const errorData = data as Record<"error" | "message", string>;
    const status =
      errorData.message || errorData.error || "Loading Audio Failed";
    setPlayerStore((s) => {
      s.playbackState = "none";
      s.status = status;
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

  if (config.similarContent && !enforceVideo)
    import("@modules/enqueueRelatedStreams").then((mod) =>
      mod.default(invidiousData.recommendedVideos),
    );

  // related streams imported into discovery after 1min 40seconds, short streams are naturally filtered out

  if (config.discover)
    import("@modules/setDiscoveries").then((mod) => {
      setTimeout(() => {
        mod.default(id, invidiousData.recommendedVideos);
      }, 1e5);
    });
}
