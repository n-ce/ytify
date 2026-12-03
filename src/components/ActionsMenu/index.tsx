import {
  addToCollection,
  getCollection,
  removeFromCollection,
} from "@modules/library";
import "./ActionsMenu.css";
import { onMount, Show, For, createEffect, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LikeButton } from "@components/MediaPartials";
import CollectionSelector from "./CollectionSelector";
import StreamItem from "@components/StreamItem";
import {
  isTopicAuthor,
  stripTopic,
  isTrackMusic,
  getTrackAuthor,
  hasCollapsedArtists,
  isValidSongDataMatch,
} from "@utils";
import {
  setStore,
  store,
  t,
  playerStore,
  getList,
  setListStore,
  addToQueue,
  queueStore,
  setQueueStore,
  openSubView,
} from "@stores";
import { getTrack, putTrack } from "@modules/trackStore";

const checkedMenuTrackIds = new Set<string>();

export default function () {
  const isMusic = isTrackMusic(store.actionsMenu);
  const useSquareMenuThumb = () => {
    const menu = store.actionsMenu;
    if (!menu) return false;
    const useAlbumThumb =
      menu.context?.src !== "collection" || menu.context?.id === "favorites";
    return Boolean(isMusic && useAlbumThumb && menu.img?.startsWith("/"));
  };
  const artists = () => {
    const menu = store.actionsMenu;
    if (!menu) return [];
    if (menu.artists?.length) return menu.artists;
    if (menu.author && isTopicAuthor(menu.author)) {
      return [
        { name: stripTopic(menu.author), id: menu.authorId || undefined },
      ];
    }
    return [];
  };

  let dialog!: HTMLDialogElement;

  function closeDialog() {
    dialog.close();
    setStore("actionsMenu", undefined);
  }
  onMount(() => {
    dialog.showModal();
  });

  const [isListenLater, setIsListenLater] = createSignal(false);
  const [viewingId, setViewingId] = createSignal<string | null>(null);
  const [isViewingAlbum, setIsViewingAlbum] = createSignal(false);

  createEffect(() => {
    const { id } = store.actionsMenu as TrackItem;
    if (id) setIsListenLater(getCollection("listenLater").includes(id));
  });

  // Auto-enrich album metadata or collapsed multi-artist credits for track in actionsMenu
  createEffect(() => {
    const menu = store.actionsMenu;
    if (!menu?.id) return;
    const needsEnrich = !menu.albumId || hasCollapsedArtists(menu);
    if (!needsEnrich || checkedMenuTrackIds.has(menu.id)) return;
    checkedMenuTrackIds.add(menu.id);

    fetch(`${store.api}/songdata?ids=${encodeURIComponent(menu.id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: any) => {
        const resolved = data?.resolved?.[menu.id];
        if (
          !resolved ||
          store.actionsMenu?.id !== menu.id ||
          !isValidSongDataMatch(menu, resolved)
        ) {
          return;
        }

        if (!menu.albumId && resolved.albumId) {
          setStore("actionsMenu", "albumId", resolved.albumId);
        }
        if (resolved.albumTitle && !menu.albumTitle) {
          setStore("actionsMenu", "albumTitle", resolved.albumTitle);
          setStore("actionsMenu", "subtext", resolved.albumTitle);
        }
        if (resolved.img && !menu.img) {
          setStore("actionsMenu", "img", resolved.img);
        }

        const shouldUpgradeArtists =
          resolved.artists?.length &&
          (!menu.artists?.length ||
            resolved.artists.length > menu.artists.length ||
            menu.artists.some(
              (a, i) => !a.id && Boolean(resolved.artists[i]?.id),
            ));

        if (shouldUpgradeArtists) {
          setStore("actionsMenu", "artists", resolved.artists);
        }

        const existing = getTrack(menu.id);
        if (existing) {
          if (!isValidSongDataMatch(existing, resolved)) return;
          let changed = false;
          if (!existing.albumId && resolved.albumId) {
            existing.albumId = resolved.albumId;
            changed = true;
          }
          if (!existing.albumTitle && resolved.albumTitle) {
            existing.albumTitle = resolved.albumTitle;
            changed = true;
          }
          if (!existing.img && resolved.img) {
            existing.img = resolved.img;
            changed = true;
          }
          const upgradeExistingArtists =
            resolved.artists?.length &&
            (!existing.artists?.length ||
              resolved.artists.length > existing.artists.length ||
              existing.artists.some(
                (a, i) => !a.id && Boolean(resolved.artists[i]?.id),
              ));
          if (upgradeExistingArtists) {
            existing.artists = resolved.artists;
            delete existing.author;
            delete existing.authorId;
            changed = true;
          }
          if (changed) {
            existing.modified = Date.now();
            putTrack(existing);
            setStore("libraryUpdated", (c) => (c || 0) + 1);
            if (shouldUpgradeArtists) {
              setListStore("list", (list) =>
                list.map((item) =>
                  item.id === menu.id
                    ? { ...item, artists: resolved.artists }
                    : item,
                ),
              );
            }
          }
        }
      })
      .catch(() => {});
  });

  return (
    <dialog
      id="actionsMenu"
      ref={dialog}
      classList={{ "is-music": useSquareMenuThumb() }}
      onclick={() => !viewingId() && !isViewingAlbum() && closeDialog()}
    >
      <StreamItem
        id={store.actionsMenu?.id || ""}
        title={store.actionsMenu?.title || ""}
        authorId={store.actionsMenu?.authorId || ""}
        author={getTrackAuthor(store.actionsMenu)}
        duration={store.actionsMenu?.duration || ""}
        type={isMusic ? "song" : "video"}
        context={store.actionsMenu?.context}
        artists={store.actionsMenu?.artists}
        albumId={store.actionsMenu?.albumId}
        albumTitle={store.actionsMenu?.albumTitle}
        img={store.actionsMenu?.img}
        subtext={store.actionsMenu?.albumTitle || store.actionsMenu?.subtext}
      />

      <ul onclick={(e: Event) => e.stopPropagation()}>
        <li class="clxnShelf" tabindex="-1">
          <LikeButton />
          <i
            aria-label={t("library_listen_later")}
            class={`ri-calendar-schedule-${isListenLater() ? "fill" : "line"}`}
            onclick={() => {
              const { actionsMenu } = store;
              if (actionsMenu) {
                if (isListenLater())
                  removeFromCollection("listenLater", [actionsMenu.id]);
                else addToCollection("listenLater", [actionsMenu]);

                setIsListenLater(!isListenLater());
              }
            }}
          ></i>
          <i aria-label={t("collection_selector_add_to")}>
            <CollectionSelector
              close={closeDialog}
              data={[store.actionsMenu as TrackItem]}
            />
          </i>
        </li>

        <li
          tabindex="0"
          onclick={() => {
            const { actionsMenu } = store;
            if (actionsMenu)
              addToQueue(
                [
                  {
                    ...actionsMenu,
                    context: { src: "", id: Date.now().toString() },
                  },
                ],
                { prepend: true },
              );

            closeDialog();
          }}
        >
          <i class="ri-skip-forward-fill"></i>
          {t("player_play_next")}
        </li>

        <li
          tabindex="1"
          onclick={() => {
            const { actionsMenu } = store;
            if (actionsMenu)
              addToQueue([
                {
                  ...actionsMenu,
                  context: { src: "", id: Date.now().toString() },
                },
              ]);
            closeDialog();
          }}
        >
          <i class="ri-list-check-2"></i>
          {t("actions_menu_enqueue")}
        </li>

        <li
          tabindex="3"
          onclick={async () => {
            const id = store.actionsMenu?.id;
            const currentTitle = store.actionsMenu?.title;
            if (!id) return;

            setQueueStore("isLoading", true);
            import("@modules/getRadio")
              .then((mod) => mod.default(id))
              .then((data) => {
                setQueueStore("list", []);
                addToQueue(
                  data.map((item) => ({
                    ...item,
                    context: { src: "queue", id: `Radio: ${currentTitle}` },
                  })),
                );
                openSubView("queue");
              })
              .catch((e) => {
                setStore(
                  "snackbar",
                  e instanceof Error ? e.message : "Unknown error",
                );
              })
              .finally(() => {
                setQueueStore("isLoading", false);
                closeDialog();
              });
          }}
        >
          <i
            class={
              queueStore.isLoading
                ? "ri-loader-3-line loading-spinner"
                : "ri-radio-line"
            }
          ></i>
          {t("actions_menu_start_radio")}
        </li>

        <Show
          when={artists().length > 0}
          fallback={
            <Show when={store.actionsMenu?.authorId}>
              <li
                tabindex="5"
                onclick={async () => {
                  const authorId = store.actionsMenu?.authorId;
                  if (!authorId || viewingId()) return;
                  setViewingId(authorId);
                  if (store.actionsMenu?.author) {
                    setListStore("name", store.actionsMenu.author);
                  }
                  try {
                    await getList(authorId, "channel");
                  } finally {
                    setViewingId(null);
                    closeDialog();
                  }
                }}
              >
                <i
                  class={
                    viewingId() === store.actionsMenu?.authorId
                      ? "ri-loader-3-line loading-spinner"
                      : "ri-user-3-line"
                  }
                ></i>
                {store.actionsMenu?.author
                  ? `View ${store.actionsMenu.author}`
                  : t("actions_menu_view_channel")}
              </li>
            </Show>
          }
        >
          <For each={artists()}>
            {(artist, i) => (
              <li
                tabindex={5 + i()}
                onclick={async () => {
                  if (!artist.id || viewingId()) return;
                  setViewingId(artist.id);
                  setListStore("name", `Artist - ${artist.name}`);
                  try {
                    await getList(artist.id, "artist");
                  } finally {
                    setViewingId(null);
                    closeDialog();
                  }
                }}
              >
                <i
                  class={
                    viewingId() === artist.id
                      ? "ri-loader-3-line loading-spinner"
                      : "ri-user-3-line"
                  }
                ></i>
                {`View ${artist.name}`}
              </li>
            )}
          </For>
        </Show>

        <Show when={store.actionsMenu?.albumId}>
          <li
            tabindex="6"
            onclick={async () => {
              if (isViewingAlbum()) return;
              const albumId = store.actionsMenu?.albumId;
              if (albumId) {
                setIsViewingAlbum(true);
                try {
                  await getList(albumId, "album");
                } finally {
                  setIsViewingAlbum(false);
                  closeDialog();
                }
              }
            }}
          >
            <i
              class={
                isViewingAlbum()
                  ? "ri-loader-3-line loading-spinner"
                  : "ri-album-fill"
              }
            ></i>
            {t("actions_menu_view_album")}
          </li>
        </Show>

        <li
          tabindex="7"
          onclick={() => {
            const output = store.actionsMenu || playerStore.data;
            const P = () => {
              let z!: HTMLDialogElement;
              onMount(() => {
                z.showModal();
              });
              return (
                <dialog
                  onclick={() => {
                    z.close();
                    z.remove();
                  }}
                  ref={z}
                  class="displayer"
                >
                  <p>{JSON.stringify(output, null, 4)}</p>
                </dialog>
              );
            };
            render(() => <P />, document.body);

            closeDialog();
          }}
        >
          <i class="ri-braces-line"></i>
          {t("actions_menu_debug_info")}
        </li>

        <li
          tabindex="8"
          onclick={() => {
            const id = store.actionsMenu?.id;
            if (id) {
              const shareUrl = `${location.origin}/${id[0]}/${id.slice(1)}`;
              if (navigator.share) {
                navigator
                  .share({
                    title: store.actionsMenu?.title || "Shared Link",
                    url: shareUrl,
                  })
                  .catch(console.error);
              } else {
                navigator.clipboard.writeText(shareUrl);
                setStore("snackbar", "Link copied to clipboard");
              }
            }
            closeDialog();
          }}
        >
          <i class="ri-share-forward-line"></i>
          {t("actions_menu_share")}
        </li>

        <li
          tabindex="9"
          onclick={() => {
            open("https://www.youtube.com/watch?v=" + store.actionsMenu?.id);
          }}
        >
          <i class="ri-youtube-fill"></i>
          {t("actions_menu_yt_link")}
        </li>
      </ul>
    </dialog>
  );
}
