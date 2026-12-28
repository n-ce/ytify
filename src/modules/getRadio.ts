import { normalizeInstanceUrl } from "@config";
import { store } from "@stores";
import { convertSStoHHMMSS, isTopicAuthor, shuffle } from "@utils";

interface InvidiousMix {
  title: string;
  mixId: string;
  videos: {
    title: string;
    videoId: string;
    author: string;
    authorId: string;
    authorUrl: string;
    videoThumbnails: {
      quality: string;
      url: string;
      width: number;
      height: number;
    }[];
    index: number;
    lengthSeconds: number;
  }[];
}

const INSTANCES = [
  "https://invi.susurrando.com",
  "https://y.com.sb",
  "https://yt.omada.cafe",
  "https://watch.privacy.com.de",
  "https://yt.chocolatemoo53.com",
];

const MIN_TOPIC_TRACKS = 3;

export default async function (
  id: string,
  topicOnly = false,
): Promise<TrackItem[]> {
  const custom = normalizeInstanceUrl(store.config.invidiousInstance);
  const candidates = custom ? [custom] : shuffle([...INSTANCES]);

  for (const instance of candidates) {
    try {
      const res = await fetch(`${instance}/api/v1/mixes/RD${id}`);
      if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);

      const data = (await res.json()) as InvidiousMix;
      const videos = topicOnly
        ? (data.videos || []).filter((v) => isTopicAuthor(v.author))
        : data.videos || [];

      if (topicOnly && videos.length < MIN_TOPIC_TRACKS) {
        throw new Error(
          `Insufficient Topic tracks (${videos.length}) in radio response`,
        );
      }

      return videos.map(
        (v) =>
          ({
            id: v.videoId,
            title: v.title,
            authorId: v.authorId,
            author: v.author,
            duration: convertSStoHHMMSS(v.lengthSeconds),
          }) as TrackItem,
      );
    } catch (e) {
      console.warn(`Instance ${instance} failed, trying next...`);
    }
  }

  throw new Error(
    topicOnly
      ? custom
        ? `Not enough Topic tracks found on custom instance ${custom}`
        : "Not enough Topic tracks found for radio"
      : custom
        ? `Custom instance ${custom} failed to generate radio`
        : "All instances failed to generate radio",
  );
}
