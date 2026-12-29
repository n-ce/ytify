import { shuffle } from "@utils";

const SUGGESTION_INSTANCES = [
  "https://yt.chocolatemoo53.com",
  "https://invi.susurrando.com",
  "https://watch.privacy.com.de",
  "https://yt.omada.cafe",
  "https://invidious.f5.si",
];

let activeSuggestionInstance = "";

async function fetchInvidiousSuggestions(
  text: string,
  signal: AbortSignal,
): Promise<string[]> {
  const candidates = activeSuggestionInstance
    ? [
        activeSuggestionInstance,
        ...shuffle(
          SUGGESTION_INSTANCES.filter((u) => u !== activeSuggestionInstance),
        ),
      ]
    : shuffle([...SUGGESTION_INSTANCES]);

  for (const instance of candidates) {
    try {
      const res = await fetch(
        `${instance}/api/v1/search/suggestions?q=${encodeURIComponent(text)}`,
        { signal, headers: { Accept: "application/json" } },
      );
      if (!res.ok) continue;
      const data = (await res.json()) as { suggestions?: unknown };
      if (Array.isArray(data?.suggestions)) {
        activeSuggestionInstance = instance;
        return data.suggestions.filter(
          (s): s is string => typeof s === "string",
        );
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      if (instance === activeSuggestionInstance) activeSuggestionInstance = "";
    }
  }
  return [];
}

/**
 * Fetches search suggestions from the music edge function (for YTM filters)
 * or directly from CORS-safe Invidious instances with sticky failover.
 */
export default async function getSearchSuggestionsData(
  text: string,
  isMusic: boolean,
  signal: AbortSignal,
): Promise<string[]> {
  if (isMusic) {
    const res = await fetch(
      `/music-search-suggestions?q=${encodeURIComponent(text)}&music=true`,
      { signal },
    );
    return (await res.json()) as string[];
  }
  return fetchInvidiousSuggestions(text, signal);
}
