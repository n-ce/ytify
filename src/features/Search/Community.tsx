import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { t } from "@stores";
import { convertSStoHHMMSS, isTopicAuthor } from "@utils";
import StreamItem from "@components/StreamItem";
import { fetchCommunityList, type CommunityListItem } from "@modules/community";

type CommunityFilter = "songs" | "videos" | "long" | "verylong";
const LONG_VIDEO_SEC = 20 * 60; // 20 minutes
const VERY_LONG_VIDEO_SEC = 60 * 60; // 1 hour

export default function Community() {
  const [items, setItems] = createSignal<CommunityListItem[]>([]);
  const [isLoading, setIsLoading] = createSignal(true);
  const [error, setError] = createSignal(false);
  const [credits, setCredits] = createSignal<number | null>(null);
  const [filter, setFilter] = createSignal<CommunityFilter>("songs");

  const filteredItems = createMemo(() => {
    const mode = filter();
    return items().filter((item) => {
      const isSong = isTopicAuthor(item.author);
      if (mode === "songs") return isSong;
      if (isSong) return false;
      if (mode === "verylong") return item.lengthSeconds >= VERY_LONG_VIDEO_SEC;
      if (mode === "long")
        return (
          item.lengthSeconds >= LONG_VIDEO_SEC &&
          item.lengthSeconds < VERY_LONG_VIDEO_SEC
        );
      return item.lengthSeconds < LONG_VIDEO_SEC;
    });
  });

  const load = async () => {
    setIsLoading(true);
    setError(false);
    try {
      const data = await fetchCommunityList();
      setItems(data.items);
      if (typeof data.credits === "number") setCredits(data.credits);
    } catch {
      setError(true);
    } finally {
      setIsLoading(false);
    }
  };

  onSettled(() => {
    void load();
  });

  return (
    <div class="homeTabPanel">
      <div class="communityMeta">
        <select
          class="communityFilter"
          aria-label="Filter community streams"
          value={filter()}
          onChange={(e) => setFilter(e.currentTarget.value as CommunityFilter)}
        >
          <option value="songs">Songs</option>
          <option value="videos">Videos</option>
          <option value="long">Long videos</option>
          <option value="verylong">Very long videos</option>
        </select>

        <Show when={credits() !== null}>
          <span>
            {t("community_points_label")}: <b>{credits()}</b>
          </span>
        </Show>
      </div>

      <Show
        when={!isLoading()}
        fallback={
          <div class="loading-container">
            <i class="ri-loader-3-line loading-spinner"></i>
          </div>
        }
      >
        <Show
          when={!error()}
          fallback={
            <div class="fallback-card">
              <p class="fallback">{t("community_error")}</p>
            </div>
          }
        >
          <Show
            when={filteredItems().length > 0}
            fallback={
              <div class="fallback-card">
                <p class="fallback">{t("community_empty")}</p>
              </div>
            }
          >
            <div class="subfeed-list">
              <For each={filteredItems()}>
                {(item) => (
                  <StreamItem
                    type={isTopicAuthor(item.author) ? "song" : "video"}
                    id={item.id}
                    title={item.title}
                    author={item.author}
                    authorId={item.authorId}
                    duration={convertSStoHHMMSS(item.lengthSeconds)}
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
