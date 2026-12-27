import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import "./Navidrome.css";
import { getList, openSubView, setStore, t } from "@stores";
import { normalizeText, shuffle } from "@utils";
import HeaderNav from "@components/HeaderNav";
import ChoiceChips, { type ChoiceChipOption } from "@components/ChoiceChips";
import StreamItem from "@components/StreamItem";
import ListItem from "@components/ListItem";
import {
  clearNavidromeHistory,
  getNavidromeHistory,
  getNdVersion,
  isNavidromeConfigured,
  loadNavidromeConfig,
  makeNdGenreId,
  saveNavidromeConfig,
} from "@modules/navidrome/config";
import {
  albumToListItem,
  artistToListItem,
  fetchGenres,
  fetchPlaylists,
  fetchStarred,
  formatCodecBadge,
  getCoverArtUrl,
  playlistToListItem,
  songToTrackItem,
} from "@modules/navidrome/client";
import {
  computeCodecFacets,
  countTrackCodecs,
  filterAndSortAlbums,
  filterAndSortArtists,
  filterAndSortTracks,
  indexedTrackToTrackItem,
  loadNavidromeIndex,
  syncNavidromeIndex,
  type NavidromeIndexSnapshot,
} from "@modules/navidrome/indexDb";
import { player } from "@modules/playback";
import type {
  NavidromeAlbumSort,
  NavidromeArtistSort,
  NavidromeAudioSort,
  NavidromeEntityTab,
  SubsonicGenre,
  SubsonicPlaylist,
} from "@modules/navidrome/types";

const PAGE_STEP = 80;

export default function NavidromeView() {
  let sectionRef!: HTMLElement;
  let searchInputRef!: HTMLInputElement;
  let sentinelRef!: HTMLDivElement;

  const initialCfg = loadNavidromeConfig();
  const VALID_TABS: NavidromeEntityTab[] = [
    "albums",
    "audio",
    "artists",
    "playlists",
    "genres",
    "starred",
    "history",
  ];
  const initialTab: NavidromeEntityTab =
    initialCfg.lastTab && VALID_TABS.includes(initialCfg.lastTab)
      ? initialCfg.lastTab
      : "albums";

  const [tab, setTab] = createSignal<NavidromeEntityTab>(initialTab);
  const [codec, setCodec] = createSignal<string>(initialCfg.lastCodec || "all");

  function persistSelection(patch: {
    lastTab?: NavidromeEntityTab;
    lastCodec?: string;
  }) {
    const cur = loadNavidromeConfig();
    saveNavidromeConfig({ ...cur, ...patch });
  }
  const [query, setQuery] = createSignal("");
  const [albumSort, setAlbumSort] = createSignal<NavidromeAlbumSort>("recent");
  const [audioSort, setAudioSort] = createSignal<NavidromeAudioSort>("recent");
  const [artistSort, setArtistSort] = createSignal<NavidromeArtistSort>("name");
  const [order, setOrder] = createSignal<"asc" | "desc">("desc");
  const [randomSeed, setRandomSeed] = createSignal(1);
  const [visibleCount, setVisibleCount] = createSignal(PAGE_STEP);

  const [snapshot, setSnapshot] = createSignal<NavidromeIndexSnapshot>({
    tracks: [],
    albums: [],
    artists: [],
    lastIndexedAt: 0,
  });
  const [playlists, setPlaylists] = createSignal<SubsonicPlaylist[]>([]);
  const [genres, setGenres] = createSignal<SubsonicGenre[]>([]);
  const [starred, setStarred] = createSignal<{
    albums: YTAlbumItem[];
    artists: YTArtistItem[];
    songs: YTItem[];
  }>({ albums: [], artists: [], songs: [] });

  const [syncing, setSyncing] = createSignal(false);
  const [syncStatus, setSyncStatus] = createSignal("");
  const [errorMsg, setErrorMsg] = createSignal("");
  const [loadingTab, setLoadingTab] = createSignal(false);

  const cfg = createMemo(() => {
    getNdVersion();
    return loadNavidromeConfig();
  });

  const configured = createMemo(() => isNavidromeConfigured(cfg()));

  const historyItems = createMemo(() => {
    getNdVersion();
    const q = normalizeText(query().trim());
    const c = codec();
    return getNavidromeHistory().filter((item) => {
      if (c === "hires") {
        const m = item.audioMeta;
        if (!((m?.bitDepth || 0) > 16 || (m?.samplingRate || 0) > 48000))
          return false;
      } else if (c !== "all") {
        const suf = (item.audioMeta?.suffix || "").toLowerCase();
        if (suf !== c) return false;
      }
      if (!q) return true;
      return (
        normalizeText(item.title).includes(q) ||
        normalizeText(item.author).includes(q) ||
        normalizeText(item.albumTitle).includes(q)
      );
    });
  });

  async function refreshIndex(force = false) {
    if (!configured() || syncing()) return;
    setErrorMsg("");
    setSyncing(true);
    try {
      const existing = await loadNavidromeIndex();
      if (existing.tracks.length || existing.albums.length) {
        setSnapshot(existing);
        if (!force && existing.lastIndexedAt > 0) return;
      }

      setSyncStatus(t("nd_syncing_index"));
      const next = await syncNavidromeIndex((p) => {
        if (p.phase === "tracks") setSyncStatus(`Audio: ${p.tracks}`);
        else if (p.phase === "albums") setSyncStatus(`Albums: ${p.albums}`);
        else if (p.phase === "meta") setSyncStatus("Saving...");
      });
      setSnapshot(next);
      setSyncStatus("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sync failed";
      setErrorMsg(msg);
      setSyncStatus("");
    } finally {
      setSyncing(false);
    }
  }

  async function loadSecondaryTab(activeTab: NavidromeEntityTab) {
    if (!configured()) return;
    if (
      activeTab !== "playlists" &&
      activeTab !== "genres" &&
      activeTab !== "starred"
    )
      return;

    setLoadingTab(true);
    setErrorMsg("");
    try {
      const currentCfg = cfg();
      if (activeTab === "playlists") {
        setPlaylists(await fetchPlaylists());
      } else if (activeTab === "genres") {
        const g = await fetchGenres();
        setGenres(g.sort((a, b) => b.songCount - a.songCount));
      } else if (activeTab === "starred") {
        const data = await fetchStarred();
        setStarred({
          albums: data.albums.map((a) => albumToListItem(a, currentCfg)),
          artists: data.artists.map((a) => artistToListItem(a, currentCfg)),
          songs: data.songs.map((s) => songToTrackItem(s, currentCfg)),
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load data");
    } finally {
      setLoadingTab(false);
    }
  }

  onSettled(() => {
    setStore((s) => {
      s.nav.navidrome.ref = sectionRef;
    });
    sectionRef.scrollIntoView();

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((n) => n + PAGE_STEP);
        }
      },
      { rootMargin: "200px" },
    );
    if (sentinelRef) io.observe(sentinelRef);
    return () => io.disconnect();
  });

  createEffect(
    () => configured(),
    (isReady) => {
      if (isReady) {
        void refreshIndex(false);
      } else {
        setSnapshot({ tracks: [], albums: [], artists: [], lastIndexedAt: 0 });
      }
    },
  );

  createEffect(
    () => ({ activeTab: tab(), ready: configured() }),
    ({ activeTab, ready }) => {
      setVisibleCount(PAGE_STEP);
      if (ready) void loadSecondaryTab(activeTab);
    },
  );

  createEffect(
    () => `${codec()}|${query()}`,
    () => {
      setVisibleCount(PAGE_STEP);
    },
  );

  const entityOptions = createMemo<ChoiceChipOption<NavidromeEntityTab>[]>(
    () => [
      { value: "albums", label: t("nd_tab_albums"), icon: "ri-album-fill" },
      { value: "audio", label: t("nd_tab_audio"), icon: "ri-music-2-line" },
      { value: "artists", label: t("nd_tab_artists"), icon: "ri-user-3-line" },
      {
        value: "playlists",
        label: t("nd_tab_playlists"),
        icon: "ri-play-list-2-fill",
      },
      {
        value: "genres",
        label: t("nd_tab_genres"),
        icon: "ri-price-tag-3-line",
      },
      { value: "starred", label: t("nd_tab_starred"), icon: "ri-heart-fill" },
      {
        value: "history",
        label: t("nd_tab_history"),
        icon: "ri-memories-fill",
      },
    ],
  );

  const codecInfo = createMemo(() => {
    const snap = snapshot();
    const { counts, hiResCount } = countTrackCodecs(snap.tracks);
    const facets = computeCodecFacets(counts);
    return { facets, hiResCount, total: snap.tracks.length };
  });

  const filteredAlbums = createMemo(() => {
    const currentCfg = cfg();
    return filterAndSortAlbums(snapshot().albums, {
      query: query(),
      codec: "all",
      sort: albumSort(),
      order: order(),
      randomSeed: randomSeed(),
    }).map((a): YTAlbumItem => ({
      id: `nd:album:${a.id}`,
      name: a.name,
      author: a.artist,
      year: a.year ? String(a.year) : "",
      img: getCoverArtUrl(a.coverArt, 360, currentCfg),
      type: "album",
    }));
  });

  const filteredAudio = createMemo(() => {
    const currentCfg = cfg();
    const showBadge = currentCfg.showFormatBadge;
    return filterAndSortTracks(snapshot().tracks, {
      query: query(),
      codec: codec(),
      sort: audioSort(),
      order: order(),
    }).map((tr) =>
      indexedTrackToTrackItem(
        tr,
        (cover) => getCoverArtUrl(cover, 300, currentCfg),
        formatCodecBadge,
        showBadge,
      ),
    );
  });

  const filteredArtists = createMemo(() => {
    const currentCfg = cfg();
    return filterAndSortArtists(snapshot().artists, {
      query: query(),
      codec: "all",
      sort: artistSort(),
      order: order(),
    }).map((a): YTArtistItem => ({
      id: `nd:artist:${a.id}`,
      name: a.name,
      subscribers: a.albumCount
        ? `${a.albumCount} album${a.albumCount === 1 ? "" : "s"}`
        : "",
      img: getCoverArtUrl(a.coverArt, 360, currentCfg),
      type: "artist",
    }));
  });

  const filteredPlaylists = createMemo(() => {
    const q = normalizeText(query().trim());
    const currentCfg = cfg();
    return playlists()
      .filter((p) => !q || normalizeText(p.name).includes(q))
      .map((p) => playlistToListItem(p, currentCfg));
  });

  const filteredGenres = createMemo(() => {
    const q = normalizeText(query().trim());
    return genres().filter((g) => !q || normalizeText(g.value).includes(q));
  });

  function playTracks(items: TrackItem[], shouldShuffle = false) {
    if (!items.length) return;
    const list = shouldShuffle ? shuffle([...items]) : [...items];
    const first = list[0];
    setStore((s) => {
      if (s.player.stream.id) s.queue.history.unshift({ ...s.player.stream });
      s.player.stream = first;
      s.player.context = { src: "navidrome", id: "Navidrome" };
      s.queue.list = list.slice(1);
    });
    void player(first.id);
  }

  const showCodecBar = () => configured() && tab() === "audio";

  const hasActiveFilter = () =>
    Boolean(query().trim()) || (tab() === "audio" && codec() !== "all");

  return (
    <section class="navidrome" ref={sectionRef}>
      <header class="sticky-bar">
        <HeaderNav
          title={<p>{t("nav_navidrome")}</p>}
          extra={
            <Show when={syncStatus()}>
              <span class="nd-header-status">{syncStatus()}</span>
            </Show>
          }
        />
        <div class="right-group">
          <Show when={configured()}>
            <i
              aria-label={t("nd_rebuild_index")}
              class={
                syncing()
                  ? "ri-loader-3-line loading-spinner"
                  : "ri-refresh-line"
              }
              onClick={() => void refreshIndex(true)}
            ></i>
          </Show>
          <i
            aria-label={t("nav_settings")}
            class="ri-settings-line"
            onClick={() => openSubView("settings")}
          ></i>
        </div>
      </header>

      <Show
        when={configured()}
        fallback={
          <article class="nd-article">
            <div class="nd-fallback-card">
              <p class="fallback">{t("nd_not_configured")}</p>
              <button
                type="button"
                class="nd-action-btn primary"
                onClick={() => openSubView("settings")}
              >
                <i class="ri-settings-line"></i>
                {t("nd_open_settings")}
              </button>
            </div>
          </article>
        }
      >
        <div class="nd-search-wrap">
          <input
            ref={searchInputRef}
            type="search"
            class="nd-search-input"
            placeholder={t("nd_search_placeholder")}
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
          <Show when={query()}>
            <button
              type="button"
              class="btn-icon"
              aria-label={t("close")}
              onClick={() => {
                setQuery("");
                searchInputRef?.focus();
              }}
            >
              <i class="ri-close-line"></i>
            </button>
          </Show>
        </div>

        <div class="nd-tabs-row">
          <Show
            when={
              tab() === "albums" || tab() === "audio" || tab() === "artists"
            }
          >
            <button
              type="button"
              class="nd-sort-btn"
              aria-label={t("list_sort_order")}
              onClick={() => setOrder(order() === "asc" ? "desc" : "asc")}
            >
              <i class={order() === "asc" ? "ri-sort-asc" : "ri-sort-desc"}></i>
            </button>
          </Show>

          <ChoiceChips
            name="nd-entity-tab"
            class="nd-entity-chips"
            ariaLabel={t("nav_navidrome")}
            options={entityOptions()}
            value={tab()}
            onSelect={(next) => {
              setTab(next);
              persistSelection({ lastTab: next });
              if (next === "artists") setOrder("asc");
              else if (next === "albums" || next === "audio") setOrder("desc");
            }}
          />

          <Show when={tab() === "albums"}>
            <select
              class="nd-sort-select"
              aria-label={t("list_sort_order")}
              value={albumSort()}
              onChange={(e) => {
                const next = e.currentTarget.value as NavidromeAlbumSort;
                setAlbumSort(next);
                if (next === "random") setRandomSeed((n) => n + 1);
                else if (next === "name" || next === "artist") setOrder("asc");
                else setOrder("desc");
              }}
            >
              <option value="recent">{t("nd_sort_recent")}</option>
              <option value="played">{t("nd_sort_played")}</option>
              <option value="frequent">{t("nd_sort_frequent")}</option>
              <option value="random">{t("nd_sort_random")}</option>
              <option value="name">{t("nd_sort_name")}</option>
              <option value="artist">{t("nd_sort_artist")}</option>
              <option value="year">{t("nd_sort_year")}</option>
            </select>
          </Show>

          <Show when={tab() === "audio"}>
            <select
              class="nd-sort-select"
              aria-label={t("list_sort_order")}
              value={audioSort()}
              onChange={(e) => {
                const next = e.currentTarget.value as NavidromeAudioSort;
                setAudioSort(next);
                if (next === "name" || next === "artist" || next === "album")
                  setOrder("asc");
                else setOrder("desc");
              }}
            >
              <option value="recent">{t("nd_sort_recent")}</option>
              <option value="frequent">{t("nd_sort_frequent")}</option>
              <option value="name">{t("nd_sort_name")}</option>
              <option value="artist">{t("nd_sort_artist")}</option>
              <option value="album">{t("nd_sort_album")}</option>
              <option value="bitrate">{t("nd_sort_bitrate")}</option>
              <option value="duration">{t("nd_sort_duration")}</option>
              <option value="year">{t("nd_sort_year")}</option>
            </select>
          </Show>

          <Show when={tab() === "artists"}>
            <select
              class="nd-sort-select"
              aria-label={t("list_sort_order")}
              value={artistSort()}
              onChange={(e) => {
                const next = e.currentTarget.value as NavidromeArtistSort;
                setArtistSort(next);
                setOrder(next === "albums" ? "desc" : "asc");
              }}
            >
              <option value="name">{t("nd_sort_name")}</option>
              <option value="albums">{t("nd_sort_albums")}</option>
            </select>
          </Show>
        </div>

        <Show when={showCodecBar()}>
          <div class="nd-codec-row" role="radiogroup" aria-label="Audio format">
            <button
              type="button"
              role="radio"
              aria-checked={codec() === "all" ? "true" : "false"}
              class={["nd-codec-chip", { active: codec() === "all" }]}
              onClick={() => {
                setCodec("all");
                persistSelection({ lastCodec: "all" });
              }}
            >
              <span>{t("nd_filter_all")}</span>
              <Show when={codecInfo().total > 0}>
                <small>{codecInfo().total}</small>
              </Show>
            </button>

            <For each={codecInfo().facets}>
              {(facet) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={codec() === facet.key ? "true" : "false"}
                  class={[
                    "nd-codec-chip",
                    {
                      active: codec() === facet.key,
                      empty: facet.count === 0 && codecInfo().total > 0,
                    },
                  ]}
                  onClick={() => {
                    setCodec(facet.key);
                    persistSelection({ lastCodec: facet.key });
                  }}
                >
                  <span>{facet.label}</span>
                  <Show when={facet.count > 0}>
                    <small>{facet.count}</small>
                  </Show>
                </button>
              )}
            </For>

            <Show when={codecInfo().hiResCount > 0}>
              <button
                type="button"
                role="radio"
                aria-checked={codec() === "hires" ? "true" : "false"}
                class={["nd-codec-chip hires", { active: codec() === "hires" }]}
                onClick={() => {
                  setCodec("hires");
                  persistSelection({ lastCodec: "hires" });
                }}
              >
                <span>{t("nd_filter_hires")}</span>
                <small>{codecInfo().hiResCount}</small>
              </button>
            </Show>
          </div>
        </Show>

        <Show when={errorMsg()}>
          <article class="nd-article">
            <div class="nd-fallback-card">
              <p class="fallback">{errorMsg()}</p>
              <button
                type="button"
                class="nd-action-btn"
                onClick={() => void refreshIndex(true)}
              >
                <i class="ri-refresh-line"></i>
                Retry
              </button>
            </div>
          </article>
        </Show>

        <Show when={syncing() && snapshot().tracks.length === 0}>
          <article class="nd-article">
            <div class="loading-container">
              <i class="ri-loader-3-line loading-spinner"></i>
              <p class="fallback">{syncStatus() || t("loading")}</p>
            </div>
          </article>
        </Show>

        {/* Albums */}
        <Show
          when={
            tab() === "albums" &&
            !errorMsg() &&
            !(syncing() && !snapshot().albums.length)
          }
        >
          <Show
            when={filteredAlbums().length > 0}
            fallback={
              <article class="nd-article">
                <div class="nd-fallback-card">
                  <p class="fallback">{t("nd_empty_results")}</p>
                  <Show when={hasActiveFilter()}>
                    <button
                      type="button"
                      class="nd-action-btn"
                      onClick={() => {
                        setCodec("all");
                        setQuery("");
                      }}
                    >
                      {t("nd_clear_filters")}
                    </button>
                  </Show>
                </div>
              </article>
            }
          >
            <div class="nd-toolbar">
              <span class="nd-count">{filteredAlbums().length} albums</span>
              <Show when={hasActiveFilter()}>
                <button
                  type="button"
                  class="nd-action-btn"
                  onClick={() => {
                    setCodec("all");
                    setQuery("");
                  }}
                >
                  {t("nd_clear_filters")}
                </button>
              </Show>
            </div>
            <div class="searchlist">
              <For each={filteredAlbums().slice(0, visibleCount())}>
                {(item) => <ListItem {...item} />}
              </For>
            </div>
          </Show>
        </Show>

        {/* Audio */}
        <Show
          when={
            tab() === "audio" &&
            !errorMsg() &&
            !(syncing() && !snapshot().tracks.length)
          }
        >
          <Show
            when={filteredAudio().length > 0}
            fallback={
              <article class="nd-article">
                <div class="nd-fallback-card">
                  <p class="fallback">{t("nd_empty_results")}</p>
                  <Show when={hasActiveFilter()}>
                    <button
                      type="button"
                      class="nd-action-btn"
                      onClick={() => {
                        setCodec("all");
                        setQuery("");
                      }}
                    >
                      {t("nd_clear_filters")}
                    </button>
                  </Show>
                </div>
              </article>
            }
          >
            <div class="nd-toolbar">
              <span class="nd-count">{filteredAudio().length} audio</span>
              <div class="nd-toolbar-actions">
                <button
                  type="button"
                  class="nd-action-btn primary"
                  onClick={() => playTracks(filteredAudio(), false)}
                >
                  <i class="ri-play-large-line"></i>
                  {t("nd_play_all")}
                </button>
                <button
                  type="button"
                  class="nd-action-btn"
                  onClick={() => playTracks(filteredAudio(), true)}
                >
                  <i class="ri-shuffle-line"></i>
                  {t("nd_shuffle_all")}
                </button>
              </div>
            </div>
            <div class="searchlist">
              <For each={filteredAudio().slice(0, visibleCount())}>
                {(item) => <StreamItem {...item} />}
              </For>
            </div>
          </Show>
        </Show>

        {/* Artists */}
        <Show
          when={
            tab() === "artists" &&
            !errorMsg() &&
            !(syncing() && !snapshot().artists.length)
          }
        >
          <Show
            when={filteredArtists().length > 0}
            fallback={
              <article class="nd-article">
                <div class="nd-fallback-card">
                  <p class="fallback">{t("nd_empty_results")}</p>
                </div>
              </article>
            }
          >
            <div class="nd-toolbar">
              <span class="nd-count">{filteredArtists().length} artists</span>
            </div>
            <div class="searchlist">
              <For each={filteredArtists().slice(0, visibleCount())}>
                {(item) => <ListItem {...item} />}
              </For>
            </div>
          </Show>
        </Show>

        {/* Playlists */}
        <Show when={tab() === "playlists"}>
          <Show
            when={!loadingTab()}
            fallback={
              <article class="nd-article">
                <div class="loading-container">
                  <i class="ri-loader-3-line loading-spinner"></i>
                </div>
              </article>
            }
          >
            <Show
              when={filteredPlaylists().length > 0}
              fallback={
                <article class="nd-article">
                  <div class="nd-fallback-card">
                    <p class="fallback">{t("nd_empty_results")}</p>
                  </div>
                </article>
              }
            >
              <div class="searchlist">
                <For each={filteredPlaylists()}>
                  {(item) => <ListItem {...item} />}
                </For>
              </div>
            </Show>
          </Show>
        </Show>

        {/* Genres */}
        <Show when={tab() === "genres"}>
          <Show
            when={!loadingTab()}
            fallback={
              <article class="nd-article">
                <div class="loading-container">
                  <i class="ri-loader-3-line loading-spinner"></i>
                </div>
              </article>
            }
          >
            <Show
              when={filteredGenres().length > 0}
              fallback={
                <article class="nd-article">
                  <div class="nd-fallback-card">
                    <p class="fallback">{t("nd_empty_results")}</p>
                  </div>
                </article>
              }
            >
              <div class="nd-genre-grid">
                <For each={filteredGenres()}>
                  {(g) => (
                    <button
                      type="button"
                      class="nd-genre-card card card--interactive"
                      onClick={() =>
                        void getList(makeNdGenreId(g.value), "playlist")
                      }
                    >
                      <span class="truncate">{g.value}</span>
                      <small>{g.songCount}</small>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </Show>

        {/* Favorites (Navidrome Starred — kept separate from ytify library) */}
        <Show when={tab() === "starred"}>
          <Show
            when={!loadingTab()}
            fallback={
              <article class="nd-article">
                <div class="loading-container">
                  <i class="ri-loader-3-line loading-spinner"></i>
                </div>
              </article>
            }
          >
            <Show
              when={
                starred().albums.length > 0 ||
                starred().artists.length > 0 ||
                starred().songs.length > 0
              }
              fallback={
                <article class="nd-article">
                  <div class="nd-fallback-card">
                    <p class="fallback">{t("nd_empty_starred")}</p>
                  </div>
                </article>
              }
            >
              <Show when={starred().songs.length > 0}>
                <div class="nd-toolbar">
                  <span class="nd-count">
                    {t("nd_tab_audio")} ({starred().songs.length})
                  </span>
                  <div class="nd-toolbar-actions">
                    <button
                      type="button"
                      class="nd-action-btn primary"
                      onClick={() => playTracks(starred().songs, false)}
                    >
                      <i class="ri-play-large-line"></i>
                      {t("nd_play_all")}
                    </button>
                  </div>
                </div>
                <div class="searchlist">
                  <For each={starred().songs}>
                    {(item) => <StreamItem {...item} />}
                  </For>
                </div>
              </Show>

              <Show when={starred().albums.length > 0}>
                <div class="nd-toolbar">
                  <span class="nd-count">
                    {t("nd_tab_albums")} ({starred().albums.length})
                  </span>
                </div>
                <div class="searchlist">
                  <For each={starred().albums}>
                    {(item) => <ListItem {...item} />}
                  </For>
                </div>
              </Show>

              <Show when={starred().artists.length > 0}>
                <div class="nd-toolbar">
                  <span class="nd-count">
                    {t("nd_tab_artists")} ({starred().artists.length})
                  </span>
                </div>
                <div class="searchlist">
                  <For each={starred().artists}>
                    {(item) => <ListItem {...item} />}
                  </For>
                </div>
              </Show>
            </Show>
          </Show>
        </Show>

        {/* Dedicated Navidrome History */}
        <Show when={tab() === "history"}>
          <Show
            when={historyItems().length > 0}
            fallback={
              <article class="nd-article">
                <div class="nd-fallback-card">
                  <p class="fallback">{t("nd_empty_history")}</p>
                </div>
              </article>
            }
          >
            <div class="nd-toolbar">
              <span class="nd-count">{historyItems().length} played</span>
              <div class="nd-toolbar-actions">
                <button
                  type="button"
                  class="nd-action-btn primary"
                  onClick={() => playTracks(historyItems(), false)}
                >
                  <i class="ri-play-large-line"></i>
                  {t("nd_play_all")}
                </button>
                <button
                  type="button"
                  class="nd-action-btn"
                  onClick={() => clearNavidromeHistory()}
                >
                  {t("list_clear_all")}
                </button>
              </div>
            </div>
            <div class="searchlist">
              <For each={historyItems()}>
                {(item) => (
                  <StreamItem
                    {...item}
                    type="song"
                    context={
                      item.context || { src: "navidrome", id: "History" }
                    }
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>

        <div ref={sentinelRef} class="nd-sentinel" aria-hidden="true" />
      </Show>
    </section>
  );
}
