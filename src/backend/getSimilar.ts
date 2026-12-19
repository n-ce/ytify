import { getClient, streamMapper } from "./utils.js";

const LB_API = "https://api.listenbrainz.org";
const LB_LABS = "https://labs.api.listenbrainz.org";
const LB_TOKEN = "3da2aae4-4f0a-4642-9b38-fcd8e6cb56d9";
const ALGORITHM =
  "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";
const UA = "ytify (https://github.com/n-ce/ytify)";

interface SimilarRecording {
  recording_mbid: string;
  recording_name?: string;
  artist_credit_name?: string;
  score?: number;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { "User-Agent": UA } });
  if (!response.ok) {
    throw new Error(`ListenBrainz ${response.status}: ${url}`);
  }
  return (await response.json()) as T;
}

async function resolveMbid(title: string, artist: string) {
  const url = `${LB_API}/1/metadata/lookup/?artist_name=${encodeURIComponent(artist)}&recording_name=${encodeURIComponent(title)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": UA, Authorization: `Token ${LB_TOKEN}` },
  });

  if (response.status === 404) {
    console.warn(`No MBID match for "${title}" by "${artist}"`);
    return null;
  }
  if (!response.ok) {
    throw new Error(`ListenBrainz ${response.status}: ${url}`);
  }

  const data = (await response.json()) as { recording_mbid?: string };
  return data.recording_mbid ?? null;
}

export default async function (params: {
  title: string;
  artist: string;
  limit?: string;
}) {
  const { title, artist, limit = "5" } = params;
  const max = Math.max(1, parseInt(limit, 10) || 5);

  const mbid = await resolveMbid(title, artist);
  if (!mbid) return [];

  const url = `${LB_LABS}/similar-recordings/json?recording_mbids=${mbid}&algorithm=${ALGORITHM}`;
  const similar = await getJson<SimilarRecording[]>(url);

  const tracks = (similar || [])
    .filter(
      (t) =>
        t.recording_mbid !== mbid && t.recording_name && t.artist_credit_name,
    )
    .slice(0, max);

  const yt = await getClient();

  const results = await Promise.all(
    tracks.map((track) => {
      const query = `${track.recording_name} ${track.artist_credit_name}`;
      return yt.music
        .search(query, { type: "song" })
        .then((res) => {
          const song = res.songs?.contents?.[0];
          return song ? streamMapper(song) : null;
        })
        .catch(() => null);
    }),
  );

  return results
    .filter((item): item is YTItem => item !== null)
    .map(({ subtext, albumId, img, ...rest }) => rest);
}
