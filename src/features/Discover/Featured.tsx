import { createSignal, For, onSettled, Show } from "solid-js";
import { getCollectionItems } from "@modules/library";
import {
  cacheArtistFeaturedOn,
  computePersonalizedDiscovery,
  DISCOVER_API,
  fetchMgrIndex,
  getCachedArtistFeaturedMap,
  type PersonalizedDiscovery,
} from "@modules/discover";
import Carousel from "@components/Carousel";
import { t, store } from "@stores";
import { rankFavoriteArtists } from "@utils";

interface FeaturedResponse {
  featuredPlaylists?: YTPlaylistItem[];
  artists?: Channel[];
}

export default function Featured() {
  const [data, setData] = createSignal<PersonalizedDiscovery>({
    featuredPlaylists: [],
    siblingPlaylists: [],
    genreAlbums: [],
    matchedLabels: [],
  });
  const [isLoading, setIsLoading] = createSignal(true);

  const load = async () => {
    const artistIds = rankFavoriteArtists(getCollectionItems("favorites")).map(
      (artist) => artist.id,
    );

    if (artistIds.length === 0) {
      setIsLoading(false);
      return;
    }

    try {
      // Load lightweight MGR index (GitHub Pages, cached 24h) in parallel with artist enrichment.
      const mgrPromise = fetchMgrIndex();
      const cachedMap = getCachedArtistFeaturedMap();
      const missingIds = artistIds.filter((id) => !cachedMap[id]).slice(0, 6);

      if (missingIds.length > 0) {
        await Promise.allSettled(
          missingIds.map(async (id) => {
            const res = await fetch(
              `${DISCOVER_API}/artist?id=${encodeURIComponent(id)}`,
            );
            if (!res.ok) return;
            const artist = (await res.json()) as YTArtistItem;
            if (Array.isArray(artist?.featuredOn) && artist.featuredOn.length) {
              cacheArtistFeaturedOn(id, artist.featuredOn);
            }
          }),
        );
      }

      const mgr = await mgrPromise;
      const personalized = computePersonalizedDiscovery(mgr, artistIds);

      // Fallback to api.ytify /featured only if di.scover yielded no featured playlists.
      if (personalized.featuredPlaylists.length === 0) {
        try {
          const res = await fetch(
            `${store.api}/featured?artistIds=${encodeURIComponent(artistIds.join(","))}`,
          );
          if (res.ok) {
            const legacy = (await res.json()) as FeaturedResponse;
            if (Array.isArray(legacy.featuredPlaylists)) {
              personalized.featuredPlaylists = legacy.featuredPlaylists;
            }
            if (Array.isArray(legacy.artists) && legacy.artists.length > 0) {
              try {
                sessionStorage.setItem(
                  "featured_artists",
                  JSON.stringify(legacy.artists),
                );
              } catch {}
            }
          }
        } catch {}
      }

      setData(personalized);
    } finally {
      setIsLoading(false);
    }
  };

  onSettled(() => {
    void load();
  });

  const hasAny = () =>
    data().featuredPlaylists.length > 0 ||
    data().siblingPlaylists.length > 0 ||
    data().genreAlbums.length > 0;

  return (
    <Show
      when={hasAny()}
      fallback={
        <div class="fallback-card">
          <Show
            when={!isLoading()}
            fallback={<i class="ri-loader-3-line loading-spinner"></i>}
          >
            <p class="fallback">{t("hub_featured_fallback")}</p>
          </Show>
        </div>
      }
    >
      <div>
        <Show when={data().matchedLabels.length > 0}>
          <div class="discover-tags">
            <For each={data().matchedLabels}>
              {(label) => <span>{label}</span>}
            </For>
          </div>
        </Show>

        <Show when={data().featuredPlaylists.length > 0}>
          <div class="discover-section">
            <h3>{t("hub_featured")}</h3>
            <Carousel
              items={data().featuredPlaylists}
              itemType="playlist"
              wrap
            />
          </div>
        </Show>

        <Show when={data().siblingPlaylists.length > 0}>
          <div class="discover-section">
            <h3>{t("discover_mood_playlists")}</h3>
            <Carousel
              items={data().siblingPlaylists}
              itemType="playlist"
              wrap
            />
          </div>
        </Show>

        <Show when={data().genreAlbums.length > 0}>
          <div class="discover-section">
            <h3>{t("discover_genre_albums")}</h3>
            <Carousel items={data().genreAlbums} itemType="album" wrap />
          </div>
        </Show>
      </div>
    </Show>
  );
}
