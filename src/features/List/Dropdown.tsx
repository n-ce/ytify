import { Show } from "solid-js";
import {
  deleteCollection,
  getLists,
  saveLists,
  getCollectionItems,
  renameCollection,
  getLibraryAlbums,
  saveAlbumToLibrary,
  removeAlbumFromLibrary,
} from "@modules/library";
import { player } from "@modules/playback";
import {
  store,
  resetList,
  setStore,
  t,
  addToQueue,
  openSubView,
} from "@stores";

export default function Dropdown() {
  const isSubscribed = () => {
    const isAlbum =
      store.list.id.startsWith("MPREb") || store.list.type === "album";
    if (isAlbum) {
      return getLibraryAlbums().some((a) => a.id === store.list.id);
    }
    return getLists(store.list.type as "channels" | "playlists").some(
      (item) => item.id === store.list.id,
    );
  };
  const setSubscribed = (_val: boolean) => {
    // Re-reads automatically in Solid 2.0 via reactive store tracking; kept minimal.
  };

  function subscriptionHandler() {
    // Determine if the current list item is an album based on store.list.id or type
    const isAlbum =
      store.list.id.startsWith("MPREb") || store.list.type === "album";

    if (isAlbum) {
      if (isSubscribed()) {
        removeAlbumFromLibrary(store.list.id); // Use store.list.id (album browseId) for removal
      } else {
        const albumData: Album = {
          name: store.list.name,
          author: store.list.author,
          img: store.list.img,
          id: store.list.id,
        };
        saveAlbumToLibrary(store.list.id, albumData); // Use store.list.id (album browseId) for saving
      }
      setSubscribed(!isSubscribed());
      return;
    }

    // Existing playlist/channel logic
    const { name, type, id, author, img } = store.list;
    if (type === "collection") return;

    let data = getLists(type as "channels" | "playlists");

    if (isSubscribed()) {
      data = data.filter((item) => item.id !== id);
    } else {
      const dataset = {
        id,
        name,
        img: img || store.list.list?.[0]?.id || "",
      } as Playlist;

      if (type === "playlists") dataset.author = author;

      data.push(dataset);
    }

    saveLists(type as "channels" | "playlists", data);
    setSubscribed(!isSubscribed());
  }
  return (
    <details>
      <summary>
        <i aria-label={t("settings_more_options")} class="ri-more-2-fill"></i>
      </summary>
      <ul id="listTools">
        <li
          id="playAllBtn"
          onClick={() => {
            const fullList =
              store.list.type === "collection"
                ? getCollectionItems(store.list.id)
                : store.list.list;
            if (!fullList.length) return;

            setStore((s) => {
              s.queue.history = [];
              s.queue.list = [];
            });
            setStore((s) => {
              s.player.stream = fullList[0];
            });
            addToQueue(fullList.slice(1));
            player(fullList[0].id);

            openSubView("queue");
          }}
        >
          <i class="ri-play-large-line"></i>
          {t("list_play")}
        </li>

        <li
          onClick={() => {
            const fullList =
              store.list.type === "collection"
                ? getCollectionItems(store.list.id)
                : store.list.list;
            setStore((s) => {
              s.queue.history = [];
            });
            addToQueue(fullList);
            openSubView("queue");
          }}
        >
          <i class="ri-list-check-2"></i>
          {t("list_enqueue")}
        </li>

        <Show when={store.list.type !== "collection" || store.list.isShared}>
          <li
            onClick={() =>
              import("@modules/listUtils").then((mod) => mod.importList())
            }
          >
            <i class="ri-import-line"></i>
            {t("list_import")}
          </li>
        </Show>

        {/* The Show condition below seems to be designed to enable the subscription button for both playlists and albums.
            Albums have type 'playlists' and their ID starts with 'OLAK5uy_'.
            Playlists have type 'playlists' but their ID typically starts with 'PL'.
            Channels have type 'channels'.
            The existing condition is:
            (store.list.type === 'channels' && !store.list.name.startsWith('Artist')) || store.list.type === 'playlists'
            This correctly covers both regular playlists and albums (which are 'playlists' type)
            and channels.
        */}
        <Show
          when={
            (store.list.type === "channels" &&
              !store.list.name.startsWith("Artist")) ||
            store.list.type === "playlists" ||
            store.list.type === "album"
          }
        >
          <li onClick={subscriptionHandler}>
            <i class={"ri-star-" + (isSubscribed() ? "fill" : "line")}></i>
            {isSubscribed()
              ? t("list_saved_to_library")
              : t("list_save_to_library")}
          </li>

          <li
            onClick={() => {
              const { type, id } = store.list;
              let url = "";

              if (id.startsWith("MPREb")) {
                url = "https://music.youtube.com/browse/" + id;
              } else if (
                type === "playlists" ||
                type === "album" ||
                id.startsWith("OLAK5uy")
              ) {
                url = "https://www.youtube.com/playlist?list=" + id;
              } else if (type === "channels") {
                url = "https://www.youtube.com/channel/" + id;
              }

              if (url) open(url);
            }}
          >
            <i class="ri-youtube-fill"></i>
            {t("actions_menu_yt_link")}
          </li>

          <li
            onClick={() => {
              const { type, id, name, author } = store.list;
              let path = "";
              let displayName = name;

              if (id.startsWith("MPREb") && type === "channels") {
                path = "artist/" + id;
                displayName = name.replace("Artist - ", "");
              } else if (type === "channels") {
                path = "channel/" + id;
              } else if (type === "album" || id.startsWith("MPREb")) {
                path = "album/" + id;
              } else if (type === "playlists") {
                path = "playlist/" + id;
              }

              if (path) {
                const shareUrl = location.origin + "/" + path;
                if (navigator.share) {
                  navigator
                    .share({
                      title: displayName + (author ? " by " + author : ""),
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
            }}
          >
            <i class="ri-share-forward-line"></i>
            {t("list_share_link")}
          </li>
        </Show>

        <Show when={store.list.type === "collection" && store.list.isReversed}>
          <li id="clearListBtn">
            <i class="ri-close-large-line"></i>
            {t("list_clear_all")}
          </li>
        </Show>

        <Show
          when={
            store.list.type === "collection" &&
            !store.list.isReversed &&
            !store.list.isShared
          }
        >
          <li
            id="deleteCollectionBtn"
            onClick={() => {
              const { id } = store.list;
              if (confirm(t("list_prompt_delete", id))) {
                deleteCollection(id);
                resetList();
              }
            }}
          >
            <i class="ri-delete-bin-2-line"></i>
            {t("list_delete")}
          </li>

          <li
            id="renameCollectionBtn"
            onClick={() => {
              const oldName = store.list.name;
              const newName = prompt(t("list_rename_prompt"), oldName);
              if (newName && newName !== oldName) {
                renameCollection(oldName, newName);
                setStore((s) => {
                  s.list.name = newName;
                  s.list.id = newName;
                });
                setStore((s) => {
                  s.snackbar = t("list_rename_success");
                });
              }
            }}
          >
            <i class="ri-edit-line"></i>
            {t("list_rename")}
          </li>

          <li
            id="shareCollectionBtn"
            onClick={() =>
              import("@modules/listUtils").then((mod) =>
                mod.shareCollection(getCollectionItems(store.list.id)),
              )
            }
          >
            <i class="ri-link"></i>
            {t("list_share")}
          </li>

          <li
            id="exportCollectionBtn"
            onClick={() => {
              const collectionData: TrackItem[] = getCollectionItems(
                store.list.id,
              );
              console.log(collectionData);
              const jsonString = JSON.stringify(collectionData, null, 2);
              navigator.clipboard
                .writeText(jsonString)
                .then(() => {
                  setStore((s) => {
                    s.snackbar = t("list_export_success");
                  });
                })
                .catch((err) => {
                  setStore((s) => {
                    s.snackbar = t("list_export_error") + err;
                  });
                });
            }}
          >
            <i class="ri-export-line"></i>
            {t("list_export")}
          </li>
        </Show>
      </ul>
    </details>
  );
}
