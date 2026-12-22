import { For, Show, createMemo } from "solid-js";
import { store } from "@stores";
import Carousel from "@components/Carousel";
import ListItem from "@components/ListItem";
import StreamItem from "@components/StreamItem";

export default function SearchResults() {
  const isAllFilter = () => store.config.searchFilter === "all";
  const carouselItems = createMemo(() =>
    isAllFilter()
      ? store.search.results.filter(
          (i) =>
            i.type === "channel" ||
            i.type === "artist" ||
            i.type === "playlist",
        )
      : [],
  );
  const streamResults = createMemo(() =>
    isAllFilter()
      ? store.search.results.filter(
          (i) =>
            i.type !== "channel" &&
            i.type !== "artist" &&
            i.type !== "playlist",
        )
      : store.search.results,
  );

  return (
    <>
      <Show when={store.search.isLoading}>
        <i class="ri-loader-3-line loading-spinner"></i>
      </Show>

      <Show when={carouselItems().length > 0}>
        <Carousel items={carouselItems()} />
      </Show>

      <div class="searchlist">
        <For each={streamResults()}>
          {(item) => (
            <Show
              when={item.type === "video" || item.type === "song"}
              fallback={<ListItem {...(item as YTListItem)} />}
            >
              <StreamItem
                {...{
                  ...(item as YTItem),
                  context: {
                    src: "search",
                    id: store.search.query,
                  },
                }}
              />
            </Show>
          )}
        </For>
      </div>
    </>
  );
}
