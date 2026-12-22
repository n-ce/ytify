import {
  addToCollection,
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

export default function () {
  const isMusic = isTopicAuthor(store.actionsMenu?.author);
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
  const [isViewingAuthor, setIsViewingAuthor] = createSignal(false);
  const [isViewingAlbum, setIsViewingAlbum] = createSignal(false);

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
        type={isMusic ? "song" : "video"}
        context={store.actionsMenu?.context}
      />

      <ul onClick={(e: Event) => e.stopPropagation()}>
        <li class="clxnShelf" tabindex="-1">
          <LikeButton />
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
          <i aria-label={t("collection_selector_add_to")}>
            <CollectionSelector
              close={closeDialog}
              data={[store.actionsMenu as TrackItem]}
            />
          </i>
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

            setQueueStore((s) => {
              s.isLoading = true;
            });
            import("@modules/getRadio")
              .then((mod) => mod.default(id))
              .then((data) => {
                setQueueStore((s) => {
                  s.list = [];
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
                setQueueStore((s) => {
                  s.isLoading = false;
                });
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

        <li
          tabindex="5"
          onClick={async () => {
            if (isViewingAuthor()) return;
            const { author, authorId } = store.actionsMenu as TrackItem;

            if (author)
              setListStore((s) => {
                s.name = isTopicAuthor(author)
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
            const output = store.actionsMenu || playerStore.data;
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

        <li
          tabindex="8"
          onClick={() => {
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
      </ul>
    </dialog>
  );
}
