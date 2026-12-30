import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "@stores";
import { getCollection } from "@modules/library";
import { fetchRelatedRecommendations } from "@modules/discover";
import StreamItem from "@components/StreamItem";

export default function Recommended() {
  const [items, setItems] = createSignal<YTItem[]>([]);
  const [isLoading, setIsLoading] = createSignal(true);

  const load = async () => {
    const historyIds = getCollection("history");
    const favoriteIds = getCollection("favorites");
    const likedIds = getCollection("liked");
    const heard = new Set(historyIds);

    const seeds = [
      ...favoriteIds.slice(0, 8),
      ...likedIds.slice(0, 8),
      ...historyIds.slice(0, 8),
    ];
    if (!seeds.length) {
      setIsLoading(false);
      return;
    }

    try {
      const results = await fetchRelatedRecommendations(seeds, 30);
      setItems(results.filter((item) => !heard.has(item.id)));
    } finally {
      setIsLoading(false);
    }
  };

  onSettled(() => {
    void load();
  });

  return (
    <Show
      when={!isLoading()}
      fallback={
        <div class="loading-container">
          <i class="ri-loader-3-line loading-spinner" />
        </div>
      }
    >
      <Show
        when={items().length > 0}
        fallback={
          <div class="fallback-card">
            <p class="fallback">{t("discover_recommended_fallback")}</p>
          </div>
        }
      >
        <div>
          <div class="communityMeta">
            <span>{t("list_streams_count", items().length.toString())}</span>
          </div>

          <div class="subfeed-list">
            <For each={items()}>
              {(item) => (
                <StreamItem
                  type={item.type}
                  id={item.id}
                  title={item.title}
                  author={item.author}
                  authorId={item.authorId}
                  duration={item.duration}
                />
              )}
            </For>
          </div>
        </div>
      </Show>
    </Show>
  );
}
