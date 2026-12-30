import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { t } from "@stores";
import { convertSStoHHMMSS, isTopicAuthor } from "@utils";
import StreamItem from "@components/StreamItem";
import { fetchCommunityList, type CommunityListItem } from "@modules/community";

type CommunityView =
  | "songs"
  | "videos"
  | "long"
  | "verylong"
  | "mv"
  | "nonmusic"
  | "popular"
  | "gems"
  | "verified"
  | "nonai";

const LONG_VIDEO_SEC = 20 * 60;
const VERY_LONG_VIDEO_SEC = 60 * 60;

interface ViewOption {
  key: CommunityView;
  label: string;
  items: CommunityListItem[];
}

export default function Community() {
  const [items, setItems] = createSignal<CommunityListItem[]>([]);
  const [isLoading, setIsLoading] = createSignal(true);
  const [error, setError] = createSignal(false);
  const [credits, setCredits] = createSignal<number | null>(null);
  const [view, setView] = createSignal<CommunityView>("songs");

  const views = createMemo<ViewOption[]>(() => {
    const all = items();
    const songs = all.filter((i) => isTopicAuthor(i.author));
    const videos = all.filter(
      (i) => !isTopicAuthor(i.author) && i.lengthSeconds < LONG_VIDEO_SEC,
    );
    const longForm = all.filter(
      (i) =>
        !isTopicAuthor(i.author) &&
        i.lengthSeconds >= LONG_VIDEO_SEC &&
        i.lengthSeconds < VERY_LONG_VIDEO_SEC,
    );
    const veryLong = all.filter((i) => i.lengthSeconds >= VERY_LONG_VIDEO_SEC);
    const musicVideos = all.filter(
      (i) => !isTopicAuthor(i.author) && i.genre === "Music",
    );
    const nonMusic = all.filter(
      (i) =>
        !isTopicAuthor(i.author) && Boolean(i.genre) && i.genre !== "Music",
    );
    const mostPlayed = [...all]
      .filter((i) => typeof i.viewCount === "number" && i.viewCount > 0)
      .sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0))
      .slice(0, 30);
    const hiddenGems = [...all]
      .filter(
        (i) =>
          typeof i.viewCount === "number" &&
          i.viewCount > 0 &&
          typeof i.likeCount === "number",
      )
      .sort(
        (a, b) =>
          (b.likeCount || 0) / (b.viewCount || 1) -
          (a.likeCount || 0) / (a.viewCount || 1),
      )
      .slice(0, 30);
    const verified = all.filter((i) => i.authorVerified === true);
    const nonAi = all.filter((i) => i.aiMade === false);

    const options: ViewOption[] = [
      { key: "songs", label: "Songs (ATV)", items: songs },
      { key: "videos", label: "Videos", items: videos },
      { key: "long", label: "Long videos (20-60m)", items: longForm },
      { key: "verylong", label: "Very long videos (60m+)", items: veryLong },
      { key: "mv", label: "Music Videos", items: musicVideos },
      { key: "nonmusic", label: "Talks & Podcasts", items: nonMusic },
      { key: "popular", label: "Most Played", items: mostPlayed },
      { key: "gems", label: "Hidden Gems", items: hiddenGems },
      { key: "verified", label: "Verified Channels", items: verified },
      { key: "nonai", label: "Non-AI", items: nonAi },
    ];

    // Always keep the core format buckets; show metadata slices when populated.
    return options.filter(
      (opt) =>
        opt.key === "songs" ||
        opt.key === "videos" ||
        opt.key === "long" ||
        opt.key === "verylong" ||
        opt.items.length > 0,
    );
  });

  const filteredItems = createMemo(() => {
    const active = views().find((opt) => opt.key === view());
    return active ? active.items : [];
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
    <div>
      <div class="communityMeta">
        <select
          class="communityFilter"
          aria-label="Filter community streams"
          value={view()}
          onChange={(e) => setView(e.currentTarget.value as CommunityView)}
        >
          <For each={views()}>
            {(opt) => (
              <option value={opt.key}>
                {opt.label} ({opt.items.length})
              </option>
            )}
          </For>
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
            <i class="ri-loader-3-line loading-spinner" />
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
