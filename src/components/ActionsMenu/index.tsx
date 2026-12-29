import {
  addToCollection,
  CACHED_COLLECTION,
  getCollection,
  removeFromCollection,
} from "@modules/library";
import "./ActionsMenu.css";
import { onSettled, Show, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { LikeButton } from "@components/MediaPartials";
import CollectionSelector from "./CollectionSelector";
import StreamItem from "@components/StreamItem";
import { isTopicAuthor, stripTopic } from "@utils";
import { setStore, store, t, getList, addToQueue, openSubView } from "@stores";

export default function () {
  const isNavidrome = () => Boolean(store.actionsMenu?.id.startsWith("nd:"));
  const isMusic = isTopicAuthor(store.actionsMenu?.author) || isNavidrome();
  let dialog!: HTMLDialogElement;

  function closeDialog() {
    dialog.close();
    setStore((s) => {
      s.actionsMenu = undefined;
    });
  }
  onSettled(() => {
    dialog.showModal();
  });

  const [isListenLater, setIsListenLater] = createSignal(() => {
    const id = store.actionsMenu?.id;
    return id ? getCollection("listenLater").includes(id) : false;
  });
  const [isCached, setIsCached] = createSignal(() => {
    const id = store.actionsMenu?.id;
    return id ? getCollection(CACHED_COLLECTION).includes(id) : false;
  });
  const [isViewingAuthor, setIsViewingAuthor] = createSignal(false);
  const [isViewingAlbum, setIsViewingAlbum] = createSignal(false);
  const canDownload = () => {
    const id = store.actionsMenu?.id;
    return Boolean(id && !isNavidrome());
  };

  return (
    <dialog
      id="actionsMenu"
      ref={dialog}
      class={{ "is-music": Boolean(isMusic) }}
      onClick={() => !isViewingAuthor() && !isViewingAlbum() && closeDialog()}
    >
      <StreamItem
        id={store.actionsMenu?.id || ""}
        title={store.actionsMenu?.title || ""}
        authorId={store.actionsMenu?.authorId || ""}
        author={store.actionsMenu?.author || ""}
        duration={store.actionsMenu?.duration || ""}
        img={store.actionsMenu?.img}
        albumId={store.actionsMenu?.albumId}
        albumTitle={store.actionsMenu?.albumTitle}
        audioMeta={store.actionsMenu?.audioMeta}
        type={isMusic ? "song" : "video"}
        context={store.actionsMenu?.context}
      />

      <ul onClick={(e: Event) => e.stopPropagation()}>
        <li class="clxnShelf" tabindex="-1">
          <LikeButton />
          <Show when={!isNavidrome()}>
            <i
              aria-label={t("library_listen_later")}
              class={`ri-calendar-schedule-${isListenLater() ? "fill" : "line"}`}
              onClick={() => {
                const { actionsMenu } = store;
                if (actionsMenu) {
                  if (isListenLater())
                    removeFromCollection("listenLater", [actionsMenu.id]);
                  else addToCollection("listenLater", [actionsMenu]);

                  setIsListenLater(!isListenLater());
                }
              }}
            ></i>
            <Show when={store.config.cachingMode !== "off"}>
              <i
                aria-label={t("hub_cached")}
                aria-pressed={isCached() ? "true" : "false"}
                class={[
                  isCached()
                    ? "ri-thunderstorms-fill"
                    : "ri-thunderstorms-line",
                ]}
                onClick={() => {
                  const { actionsMenu } = store;
                  if (actionsMenu) {
                    if (isCached())
                      removeFromCollection(CACHED_COLLECTION, [actionsMenu.id]);
                    else addToCollection(CACHED_COLLECTION, [actionsMenu]);

                    setIsCached(!isCached());
                  }
                }}
              />
            </Show>
            <i aria-label={t("collection_selector_add_to")}>
              <CollectionSelector
                close={closeDialog}
                data={[store.actionsMenu as TrackItem]}
              />
            </i>
          </Show>
        </li>

        <li
          tabindex="0"
          onClick={() => {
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
          onClick={() => {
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
          onClick={async () => {
            const id = store.actionsMenu?.id;
            const currentTitle = store.actionsMenu?.title;
            if (!id) return;

            setStore((s) => {
              s.queue.isLoading = true;
            });
            const topicOnly = isTopicAuthor(store.actionsMenu?.author);
            const fetchRadio = id.startsWith("nd:")
              ? import("@modules/navidrome/playback").then((mod) =>
                  mod.getNavidromeRadio(id),
                )
              : import("@modules/getRadio").then((mod) =>
                  mod.default(id, topicOnly),
                );
            fetchRadio
              .then((data) => {
                setStore((s) => {
                  s.queue.list = [];
                });
                addToQueue(
                  data.map((item) => ({
                    ...item,
                    context: { src: "queue", id: `Radio: ${currentTitle}` },
                  })),
                );
                openSubView("queue");
              })
              .catch((e) => {
                setStore((s) => {
                  s.snackbar = e instanceof Error ? e.message : "Unknown error";
                });
              })
              .finally(() => {
                setStore((s) => {
                  s.queue.isLoading = false;
                });
                closeDialog();
              });
          }}
        >
          <i
            class={
              store.queue.isLoading
                ? "ri-loader-3-line loading-spinner"
                : "ri-radio-line"
            }
          ></i>
          {t("actions_menu_start_radio")}
        </li>

        <li
          tabindex="5"
          onClick={async () => {
            if (isViewingAuthor()) return;
            const { author, authorId } = store.actionsMenu as TrackItem;

            if (author)
              setStore((s) => {
                s.list.name = isTopicAuthor(author)
                  ? "Artist - " + stripTopic(author)
                  : "";
              });

            if (authorId) {
              setIsViewingAuthor(true);
              try {
                await getList(authorId, isMusic ? "artist" : "channel");
              } finally {
                setIsViewingAuthor(false);
                closeDialog();
              }
            }
          }}
        >
          <i
            class={
              isViewingAuthor()
                ? "ri-loader-3-line loading-spinner"
                : "ri-user-3-line"
            }
          ></i>
          {t(
            isMusic ? "actions_menu_view_artist" : "actions_menu_view_channel",
          )}
        </li>

        <Show when={store.actionsMenu?.albumId}>
          <li
            tabindex="6"
            onClick={async () => {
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
          onClick={() => {
            const output = store.actionsMenu || store.player.data;
            const P = () => {
              let z!: HTMLDialogElement;
              onSettled(() => {
                z.showModal();
              });
              return (
                <dialog
                  onClick={() => {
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

        <Show when={canDownload()}>
          <li
            tabindex="7"
            onClick={async () => {
              const item = store.actionsMenu;
              closeDialog();
              if (!item?.id) return;
              const artist = stripTopic(item.author || "");
              const name = artist
                ? `${artist} - ${item.title}`
                : item.title || item.id;
              setStore((s) => {
                s.snackbar = `Preparing ${name}...`;
              });
              const { downloadCachedOpus } =
                await import("@modules/audioCache");
              const ok = await downloadCachedOpus(item.id, name, true);
              setStore((s) => {
                s.snackbar = ok ? `Downloaded ${name}.opus` : "Download failed";
              });
            }}
          >
            <i class="ri-export-line"></i>
            {t("actions_menu_download_audio")}
          </li>
        </Show>

        <Show when={!isNavidrome()}>
          <li
            tabindex="8"
            onClick={() => {
              const id = store.actionsMenu?.id;
              if (id) {
                const shareUrl = `${location.origin}/?s=${id}`;
                if (navigator.share) {
                  navigator
                    .share({
                      title: store.actionsMenu?.title || "Shared Link",
                      url: shareUrl,
                    })
                    .catch(console.error);
                } else {
                  navigator.clipboard.writeText(shareUrl);
                  setStore((s) => {
                    s.snackbar = "Link copied to clipboard";
                  });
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
            onClick={() => {
              open("https://www.youtube.com/watch?v=" + store.actionsMenu?.id);
            }}
          >
            <i class="ri-youtube-fill"></i>
            {t("actions_menu_yt_link")}
          </li>
        </Show>
      </ul>
    </dialog>
  );
}
