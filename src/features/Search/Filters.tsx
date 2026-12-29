import { For } from "solid-js";
import {
  store,
  setStore,
  getSearchResults,
  updateParam,
  t,
  setConfig,
} from "@stores";

const FILTER_OPTIONS: ReadonlyArray<{ value: string; label: TranslationKeys }> =
  [
    { value: "all", label: "search_filter_all" },
    { value: "relevance", label: "search_filter_videos" },
    { value: "upload_date", label: "search_filter_date" },
    { value: "view_count", label: "search_filter_views" },
    { value: "playlist", label: "search_filter_playlists" },
    { value: "channel", label: "search_filter_channels" },
    { value: "song", label: "search_filter_music_songs" },
    { value: "album", label: "search_filter_music_albums" },
    { value: "artist", label: "search_filter_music_artists" },
  ];

export default function () {
  function selectFilter(value: string) {
    if (store.config.searchFilter === value) return;
    store.search.observer.disconnect();
    const inputEl = document.querySelector<HTMLInputElement>(".superInput");
    const nextQuery = (inputEl?.value ?? store.search.query).trim();
    setStore((s) => {
      s.search.page = 1;
      s.search.results = [];
      if (nextQuery) s.search.query = nextQuery;
    });
    setConfig("searchFilter", value);
    updateParam("f", value === "all" ? "" : value);

    // Pass both the current DOM input value and the new filter explicitly:
    // Input onInput doesn't write store.search.query per keystroke, and Solid 2.0
    // batches setStore writes so reading store values right after can be stale.
    void getSearchResults(true, nextQuery, value);
  }

  return (
    <div class="searchFilters" role="radiogroup" aria-label={t("nav_search")}>
      <For each={FILTER_OPTIONS}>
        {(opt) => {
          const isActive = () => store.config.searchFilter === opt.value;
          return (
            <button
              type="button"
              role="radio"
              aria-checked={isActive() ? "true" : "false"}
              class={["filterChip", { active: isActive() }]}
              onClick={() => selectFilter(opt.value)}
            >
              {t(opt.label)}
            </button>
          );
        }}
      </For>
    </div>
  );
}
