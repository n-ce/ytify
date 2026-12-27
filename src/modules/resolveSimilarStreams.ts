import { fetchInvidiousSearch } from "@modules/getSearchResults";
import { isTopicAuthor, normalizeAuthorKey, normalizeText } from "@utils";

export interface SimilarSuggestion {
  title: string;
  artist: string;
}

const NOISE_VERSION_RE =
  /\b(karaoke|instrumental|cover|tribute|parody|nightcore|sped\s*up|slowed|reverb|8d\s*audio)\b/i;

function cleanMatchText(value: string): string {
  return normalizeText(value)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripParenthetical(value: string): string {
  return value.replace(/\s*[([][^)\]]*[)\]]/g, " ").trim();
}

function splitArtistTokens(artist: string): string[] {
  return artist
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bwith\b|\bx\b|\/)\s*/i)
    .map((part) => cleanMatchText(part))
    .filter((part) => part.length >= 2);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsPhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  if (haystack === needle) return true;
  if (needle.length < 3) return false;
  return new RegExp(`(?:^|\\s)${escapeRegExp(needle)}(?:\\s|$)`).test(haystack);
}

function artistMatches(
  expectedArtist: string,
  candidateAuthor: string,
): boolean {
  const expectedFull = cleanMatchText(expectedArtist);
  const candidate = cleanMatchText(normalizeAuthorKey(candidateAuthor));
  if (!expectedFull || !candidate) return false;
  if (candidate === expectedFull) return true;

  const expectedTokens = splitArtistTokens(expectedArtist);
  const candidateTokens = splitArtistTokens(
    normalizeAuthorKey(candidateAuthor),
  );

  for (const token of expectedTokens) {
    if (candidateTokens.includes(token)) return true;
    if (token.length >= 3 && containsPhrase(candidate, token)) return true;
    if (candidate.length >= 3 && containsPhrase(expectedFull, candidate)) {
      return true;
    }
  }

  return false;
}

function titleMatches(expectedTitle: string, candidateTitle: string): boolean {
  const expectedFull = cleanMatchText(expectedTitle);
  const candidateFull = cleanMatchText(candidateTitle);
  if (!expectedFull || !candidateFull) return false;

  // Reject karaoke/cover/tribute/sped-up versions unless requested.
  if (
    NOISE_VERSION_RE.test(candidateTitle) &&
    !NOISE_VERSION_RE.test(expectedTitle)
  ) {
    return false;
  }

  const expectedBase = cleanMatchText(stripParenthetical(expectedTitle));
  const candidateBase = cleanMatchText(stripParenthetical(candidateTitle));

  if (candidateFull === expectedFull || candidateBase === expectedBase) {
    return true;
  }

  if (expectedBase.length >= 4 && containsPhrase(candidateBase, expectedBase)) {
    return true;
  }

  if (
    candidateBase.length >= 4 &&
    containsPhrase(expectedBase, candidateBase)
  ) {
    return true;
  }

  return false;
}

/** Picks the best verified match for a `{ title, artist }` suggestion, or null. */
export function pickBestSimilarMatch(
  results: (YTItem | YTListItem)[],
  suggestion: SimilarSuggestion,
): YTItem | null {
  const expectedTitle = cleanMatchText(stripParenthetical(suggestion.title));
  const expectedArtist = cleanMatchText(suggestion.artist);

  let best: YTItem | null = null;
  let bestScore = -1;

  for (const item of results) {
    if (item.type !== "song" && item.type !== "video") continue;
    if (!artistMatches(suggestion.artist, item.author)) continue;
    if (!titleMatches(suggestion.title, item.title)) continue;

    let score = 0;
    const candidateTitle = cleanMatchText(stripParenthetical(item.title));
    const candidateAuthor = cleanMatchText(normalizeAuthorKey(item.author));
    if (candidateTitle === expectedTitle) score += 4;
    if (candidateAuthor === expectedArtist) score += 3;
    if (isTopicAuthor(item.author)) score += 2;
    if (item.type === "song") score += 1;

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best;
}

/**
 * Resolves ListenBrainz `{ title, artist }` suggestions into playable YTItems
 * on the client using the exact same Invidious `song` filter logic (Topic
 * preference, verified OAC Art Track fallback, Shorts filtering, and instance
 * failover), verifying both artist and title before accepting a match.
 */
export default async function resolveSimilarStreams(
  suggestions: SimilarSuggestion[],
  signal?: AbortSignal,
): Promise<YTItem[]> {
  if (!Array.isArray(suggestions) || suggestions.length === 0) return [];

  const settled = await Promise.allSettled(
    suggestions
      .filter((s) => s?.title && s?.artist)
      .map(async (suggestion) => {
        const results = await fetchInvidiousSearch(
          `${suggestion.title} ${suggestion.artist}`,
          "song",
          signal,
        );
        return pickBestSimilarMatch(results, suggestion);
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
