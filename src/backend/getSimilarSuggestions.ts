const LB_API = "https://api.listenbrainz.org";
const LB_LABS = "https://labs.api.listenbrainz.org";
const ALGORITHM =
  "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";
const UA = "ytify (https://github.com/n-ce/ytify)";

interface SimilarRecording {
  recording_mbid: string;
  recording_name?: string;
  artist_credit_name?: string;
  score?: number;
}

export interface SimilarSuggestion {
  title: string;
  artist: string;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { "User-Agent": UA } });
  if (!response.ok) {
    throw new Error(`ListenBrainz ${response.status}: ${url}`);
  }
  return (await response.json()) as T;
}

async function resolveMbid(title: string, artist: string, token: string) {
  const url = `${LB_API}/1/metadata/lookup/?artist_name=${encodeURIComponent(artist)}&recording_name=${encodeURIComponent(title)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": UA, Authorization: `Token ${token}` },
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
  token?: string;
}): Promise<SimilarSuggestion[]> {
  const { title, artist, limit = "5" } = params;
  const token =
    params.token ||
    (typeof process !== "undefined" ? process.env?.LB_TOKEN : undefined);
  if (!token) {
    console.warn("LB_TOKEN is not configured; skipping ListenBrainz lookup.");
    return [];
  }
  const max = Math.min(20, Math.max(1, parseInt(limit, 10) || 5));

  const mbid = await resolveMbid(title, artist, token);
  if (!mbid) return [];

  const url = `${LB_LABS}/similar-recordings/json?recording_mbids=${mbid}&algorithm=${ALGORITHM}`;
  const similar = await getJson<SimilarRecording[]>(url);

  return (similar || [])
    .filter(
      (t) =>
        t.recording_mbid !== mbid && t.recording_name && t.artist_credit_name,
    )
    .slice(0, max)
    .map((t) => ({
      title: t.recording_name as string,
      artist: t.artist_credit_name as string,
    }));
}
