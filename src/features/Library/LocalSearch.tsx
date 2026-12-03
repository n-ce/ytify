import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import { type LibrarySort } from "@config";
import { getTracksMap } from "@modules/library";
import { t, store } from "@stores";
import StreamItem from "@components/StreamItem";

function TrackRow(props: { item: TrackItem; contextId: string }) {
  return (
    <StreamItem
      {...props.item}
      type={props.item.artists?.length ? "song" : "video"}
      context={{ src: "search", id: props.contextId }}
    />
  );
}

export default function (props: { sort: LibrarySort }) {
  let searchBar!: HTMLInputElement;
  const [searchText, setSearchText] = createSignal("");
  const [debouncedSearchText, setDebouncedSearchText] = createSignal("");
  const [isTruncated, setIsTruncated] = createSignal(false);
  const [searchFn, setSearchFn] = createSignal<
    | ((
        searchTerm: string,
        tracksMap: Collection,
      ) => { results: TrackItem[]; isTruncated: boolean })
    | null
  >(null);

  const loadFinder = async () => {
    if (searchFn()) return;
    const mod = await import("@modules/finder");
    setSearchFn(() => mod.default);
  };

  const tracksMap = createMemo(() => {
    store.libraryUpdated;
    return getTracksMap();
  });

  // The Tracks shelf is a full dump of the local library, newest first unless
  // the sort toggle asks for alphabetical order.
  const sortedTracks = createMemo(() => {
    const tracks = Object.values(tracksMap());
    return props.sort === "name"
      ? tracks.toSorted((a, b) => a.title.localeCompare(b.title))
      : tracks.toSorted((a, b) => (b.modified || 0) - (a.modified || 0));
  });

  let debounceTimer: NodeJS.Timeout;
  const handleInput = () => {
    const value = searchBar.value;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      setDebouncedSearchText(value);
    }, 300);
    setSearchText(value);
  };

  onCleanup(() => clearTimeout(debounceTimer));

  const searchResults = createMemo(() => {
    const finder = searchFn();
    if (!finder) return [];
    const { results, isTruncated } = finder(debouncedSearchText(), tracksMap());
    setIsTruncated(isTruncated);
    return results;
  });

  return (
    <>
      <input
        ref={searchBar}
        type="text"
        placeholder={t("library_search_placeholder")}
        onInput={handleInput}
        onFocus={loadFinder}
      />
      <Show
        when={debouncedSearchText()}
        fallback={
          <Show
            when={sortedTracks().length > 0}
            fallback={
              <div class="fallback-card">
                <p class="fallback">{t("library_empty")}</p>
              </div>
            }
          >
            <div class="track-list">
              <For each={sortedTracks()}>
                {(item) => <TrackRow item={item} contextId="tracks" />}
              </For>
            </div>
          </Show>
        }
      >
        <Show
          when={searchResults().length > 0}
          fallback={
            <Show when={searchFn()}>
              <div class="fallback-card">
                <p class="fallback">{t("library_no_tracks")}</p>
              </div>
            </Show>
          }
        >
          <div class="track-list">
            <For each={searchResults()}>
              {(item) => <TrackRow item={item} contextId={searchText()} />}
            </For>
          </div>
        </Show>
        <Show when={isTruncated()}>
          <div class="truncated-message">{t("library_too_many_results")}</div>
        </Show>
      </Show>
    </>
  );
}
