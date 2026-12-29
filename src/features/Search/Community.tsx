import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "@stores";
import { convertSStoHHMMSS, isTopicAuthor } from "@utils";
import StreamItem from "@components/StreamItem";
import { fetchCommunityList, type CommunityListItem } from "@modules/community";

export default function Community() {
  const [items, setItems] = createSignal<CommunityListItem[]>([]);
  const [isLoading, setIsLoading] = createSignal(true);
  const [error, setError] = createSignal(false);
  const [credits, setCredits] = createSignal<number | null>(null);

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
      <Show when={credits() !== null}>
        <p class="communityMeta">
          <span>
            {t("community_points_label")}: <b>{credits()}</b>
          </span>
        </p>
      </Show>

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
            when={items().length > 0}
            fallback={
              <div class="fallback-card">
                <p class="fallback">{t("community_empty")}</p>
              </div>
            }
          >
            <div class="subfeed-list">
              <For each={items()}>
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
