import { fetchInvidiousSearch } from "@modules/getSearchResults";

export interface SimilarSuggestion {
  title: string;
  artist: string;
}

/**
 * Resolves ListenBrainz `{ title, artist }` suggestions into playable YTItems
 * on the client using the exact same Invidious `song` filter logic (Topic
 * preference, verified OAC Art Track fallback, Shorts filtering, and instance
 * failover).
 */
export default async function resolveSimilarStreams(
  suggestions: SimilarSuggestion[],
  signal?: AbortSignal,
): Promise<YTItem[]> {
  if (!Array.isArray(suggestions) || suggestions.length === 0) return [];

  const settled = await Promise.allSettled(
    suggestions
      .filter((s) => s?.title && s?.artist)
      .map(async ({ title, artist }) => {
        const results = await fetchInvidiousSearch(
          `${title} ${artist}`,
          "song",
          signal,
        );
        const match = results.find(
          (item): item is YTItem =>
            item.type === "song" || item.type === "video",
        );
        return match ?? null;
      }),
  );

  const seen = new Set<string>();
  const resolved: YTItem[] = [];

  for (const entry of settled) {
    if (entry.status !== "fulfilled" || !entry.value) continue;
    const item = entry.value;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    resolved.push(item);
  }

  return resolved;
}
