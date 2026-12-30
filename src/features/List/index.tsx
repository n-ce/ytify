import { createSignal, onSettled, Show, onCleanup, lazy } from "solid-js";
import "./List.css";
import {
  store,
  setStore,
  addToQueue,
  resetList,
  t,
  openSubView,
  setConfig,
  setDrawer,
} from "@stores";
import {
  generateImageUrl,
  sortCollection,
  normalizeText,
  type SortBy,
} from "@utils";
import {
  fetchCollection,
  removeFromCollection,
  getCollectionItems,
} from "@modules/library";
import Dropdown from "./Dropdown";
import Results from "./Results";
import CollectionSelector from "@components/ActionsMenu/CollectionSelector";
import Carousel from "@components/Carousel";
import ListItem from "@components/ListItem";
import HeaderNav from "@components/HeaderNav";

// Favorites-only shelf: keep its ranking/cache/enrichment code out of every
// other collection's chunk.
const ArtistCarousel = lazy(() => import("./ArtistCarousel"));

export default function () {
  let listSection!: HTMLElement;

  const [markMode, setMarkMode] = createSignal(false);
  const [isSearching, setIsSearching] = createSignal(false);
  const [markList, setMarkList] = createSignal<string[]>([]);
  const [localSortBy, setLocalSortBy] = createSignal<SortBy>(
    store.config.sortBy,
  );
  const [localSortOrder, setLocalSortOrder] = createSignal<"asc" | "desc">(
    store.config.sortOrder,
  );
  const [showSortable, setShowSortable] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal("");

  const isAlbum = () =>
    store.list.type === "album" ||
    store.list.id.startsWith("MPREb") ||
    store.list.id.startsWith("OLAK5uy");

  const getSourceItems = () => {
    let source =
      store.list.type === "collection" && !store.list.isShared
        ? getCollectionItems(store.list.id)
        : (store.list.list as TrackItem[]);

    if (
      store.list.type === "collection" &&
      !store.list.reservedCollections.includes(store.list.id) &&
      (store.config.sortBy !== "modified" || store.config.sortOrder === "asc")
    ) {
      source = sortCollection(
        source,
        store.config.sortBy,
        store.config.sortOrder,
      );
    }

    return source || [];
  };

  const filteredItems = () => {
    const rawQuery = searchQuery().trim();
    if (!rawQuery) return store.list.list as TrackItem[];

    const source = getSourceItems();

    const query = normalizeText(rawQuery);

    return source.filter((item) => {
      if (!item) return false;
      return (
        normalizeText(item.title).includes(query) ||
        normalizeText(item.author).includes(query)
      );
    });
  };

  onSettled(() => {
    setStore((s) => {
      s.nav.list.ref = listSection;
    });
    listSection.scrollIntoView();
  });

  onCleanup(() => {
    if (store.list.id) {
      setDrawer("lastList", {
        id: store.list.id,
        type:
          store.list.type === "playlists"
            ? "playlist"
            : store.list.type === "channels"
              ? "channel"
              : store.list.type,
        shared: store.list.isShared,
      });
    }
    resetList();
  });

  const MarkBar = () => {
    const currentList = () =>
      searchQuery().trim() ? filteredItems() : getSourceItems();

    // Every local collection is removable, including the reserved ones. Shared
    // views and the virtual discovery feed have nothing to remove from.
    const canRemoveFrom = () =>
      store.list.type === "collection" && !store.list.isShared;

    return (
      <div class="markBar">
        <i
          aria-label={t("list_mark_all")}
          class={"ri-checkbox-multiple-fill"}
          onClick={() => {
            const items = currentList();
            if (markList().length === items.length && items.length > 0)
              setMarkList([]);
            else setMarkList(items.map((v) => v.id));
          }}
        ></i>

        <Show when={canRemoveFrom()}>
          <i
            aria-label={t("list_remove_marked")}
            class="ri-indeterminate-circle-line"
            onClick={() => {
              removeFromCollection(store.list.id, markList());
              setMarkList([]);
            }}
          ></i>
        </Show>

        <Show when={markList().length}>
          <span>{markList().length}</span>
          <i
            aria-label={t("list_enqueue_marked")}
            class="ri-list-check-2"
            onClick={() => {
              const allSource = getSourceItems();
              const listToEnqueue = markList()
                .map((id) => allSource.find((v) => v.id === id))
                .filter(Boolean) as TrackItem[];

              if (listToEnqueue.length) {
                setStore((s) => {
                  s.queue.history = [];
                });
                addToQueue(listToEnqueue);
                openSubView("queue");
              }
            }}
          ></i>

          <i aria-label={t("collection_selector_add_to")}>
            <CollectionSelector
              data={
                markList()
                  .map((id) => getSourceItems().find((v) => v.id === id))
                  .filter(Boolean) as TrackItem[]
              }
            />
          </i>
        </Show>
      </div>
    );
  };

  const SearchInput = () => (
    <input
      ref={(el) => setTimeout(() => el?.focus(), 10)}
      autofocus
      type="text"
      class="listSearchInput"
      placeholder="Search within List"
      value={searchQuery()}
      onInput={(e) => {
        setSearchQuery(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setIsSearching(false);
          setSearchQuery("");
        }
      }}
    />
  );

  const renderResults = () => (
    <Results
      items={filteredItems()}
      draggable={
        showSortable() &&
        localSortBy() === "modified" &&
        !store.list.reservedCollections.includes(store.list.id) &&
        !isSearching()
      }
      mark={{
        mode: markMode,
        set: (id: string) => {
          setMarkList((prev) =>
            prev.includes(id)
              ? prev.filter((item) => item !== id)
              : [...prev, id],
          );
        },
        get: (id: string) => markList().includes(id),
      }}
    />
  );

  return (
    <section
      ref={listSection}
      id="listSection"
      class={{
        "album-section": isAlbum(),
      }}
    >
      <header class="sticky-bar">
        <HeaderNav
          title={
            <Show when={!markMode()} fallback={<MarkBar />}>
              <Show when={!isSearching()} fallback={<SearchInput />}>
                <p
                  onClick={() =>
                    setStore((s) => {
                      s.list.showStreamsNumber = !s.list.showStreamsNumber;
                    })
                  }
                  id="listTitle"
                >
                  {store.list.showStreamsNumber
                    ? t(
                        "list_streams_count",
                        (
                          store.list.length ||
                          store.list.list?.length ||
                          0
                        ).toString(),
                      )
                    : store.list.name}
                </p>
              </Show>
            </Show>
          }
          extra={
            <Show when={!markMode()} fallback={<MarkBar />}>
              <Show when={isSearching()}>
                <SearchInput />
              </Show>
            </Show>
          }
        />

        <div class="right-group">
          <i
            aria-label={t("nav_search")}
            class={isSearching() ? "ri-close-line" : "ri-search-2-line"}
            onClick={() => {
              const next = !isSearching();
              setIsSearching(next);
              if (!next) setSearchQuery("");
            }}
          ></i>
          <i
            aria-label={t("list_mark_mode")}
            aria-checked={markMode() ? "true" : "false"}
            class={markMode() ? "ri-checkbox-fill" : "ri-checkbox-line"}
            onClick={() => {
              const next = !markMode();
              setMarkMode(next);
              if (!next) setMarkList([]);
            }}
          ></i>
        </div>
        <Dropdown />
      </header>

      <Show
        when={
          store.list.type === "collection" &&
          store.list.id &&
          !store.list.reservedCollections.includes(store.list.id)
        }
      >
        <span class="sortBar">
          <label for="sortMenu">{t("list_sort_order")} :</label>
          <select
            id="sortMenu"
            onChange={(e) => {
              const newSortBy = e.target.value as SortBy;
              setLocalSortBy(newSortBy);
              setConfig("sortBy", newSortBy);
              void fetchCollection(store.list.id, false, {
                sortBy: newSortBy,
                sortOrder: localSortOrder(),
              });
            }}
          >
            <option value="modified" selected={localSortBy() === "modified"}>
              {t("list_sort_modified")}
            </option>
            <option value="name" selected={localSortBy() === "name"}>
              {t("list_sort_name")}
            </option>
            <option value="artist" selected={localSortBy() === "artist"}>
              {t("list_sort_artist")}
            </option>
            <option value="duration" selected={localSortBy() === "duration"}>
              {t("list_sort_duration")}
            </option>
          </select>
          <Show
            when={
              localSortBy() === "modified" &&
              !store.list.reservedCollections.includes(store.list.id)
            }
          >
            <i
              class={["ri-draggable", { active: showSortable() }]}
              onClick={() => setShowSortable(!showSortable())}
            ></i>
          </Show>
          <i
            class={localSortOrder() === "asc" ? "ri-sort-asc" : "ri-sort-desc"}
            onClick={() => {
              const newOrder = localSortOrder() === "asc" ? "desc" : "asc";
              setConfig("sortOrder", newOrder);
              setLocalSortOrder(newOrder);
              void fetchCollection(store.list.id, false, {
                sortBy: localSortBy(),
                sortOrder: newOrder,
              });
            }}
          ></i>
        </span>
      </Show>

      <Show
        when={
          store.list.artistAlbums.length > 0 ||
          store.list.artistEps.length > 3 ||
          store.list.artistFeaturedOn.length > 0 ||
          store.list.artistRelated.length > 0
        }
      >
        <div class="list-carousels">
          <Show when={store.list.artistAlbums.length}>
            <Carousel
              items={store.list.artistAlbums}
              renderItem={(album) => (
                <ListItem
                  name={album.name}
                  year={album.year}
                  img={album.img}
                  author={album.author}
                  id={album.id}
                  type="album"
                />
              )}
            />
          </Show>

          <Show when={store.list.artistEps.length > 3}>
            <Carousel
              items={store.list.artistEps}
              renderItem={(album) => (
                <ListItem
                  name={album.name}
                  year={album.year}
                  img={album.img}
                  author={album.author}
                  id={album.id}
                  type="album"
                />
              )}
            />
          </Show>

          <Show when={store.list.artistFeaturedOn.length > 0}>
            <Carousel
              items={store.list.artistFeaturedOn}
              itemType="playlist"
              wrap
            />
          </Show>

          <Show when={store.list.artistRelated.length > 0}>
            <Carousel items={store.list.artistRelated} itemType="artist" wrap />
          </Show>
        </div>
      </Show>

      <Show
        when={store.list.id === "favorites" && store.list.type === "collection"}
      >
        <ArtistCarousel items={getSourceItems()} />
      </Show>

      <Show when={isAlbum()} fallback={renderResults()}>
        <div class="album-layout">
          <Show when={store.config.loadImage}>
            <img
              src={generateImageUrl(store.list.img, "720")}
              alt={store.list.name}
              class="list-thumbnail"
            />
          </Show>
          {renderResults()}
        </div>
      </Show>
    </section>
  );
}
