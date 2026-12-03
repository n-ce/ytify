import { Accessor, Show, createSignal } from "solid-js";
import "./StreamItem.css";
import {
  hostResolver,
  generateImageUrl,
  isTrackMusic,
  getTrackAuthor,
} from "@utils";
import { config } from "@config";
import { removeFromCollection, getCollectionItems } from "@modules/library";
import { player } from "@modules/playback";
import {
  setStore,
  store,
  queueStore,
  setQueueStore,
  listStore,
  navStore,
  setNavStore,
  playerStore,
  setPlayerStore,
} from "@stores";
import { getCachedThumbnailUrl } from "@modules/audioCache";

export default function (
  data: YTItem & {
    draggable?: boolean;
    inQueue?: boolean;
    context?: {
      src: Context;
      id: string;
    };
    mark?: {
      mode: Accessor<boolean>;
      set: (id: string) => void;
      get: (id: string) => boolean;
    };
    removeMode?: boolean;
  },
) {
  const [getImage, setImage] = createSignal("");

  let parent!: HTMLAnchorElement;

  const isAlbum =
    data.context?.id?.startsWith("MPREb") || listStore.type === "album";
  const isFromArtist = data.context?.id?.startsWith("Artist - ");
  const isMusic = isTrackMusic(data);
  const music =
    isMusic ||
    data.type === "song" ||
    data.context?.id === "favorites" ||
    isFromArtist ||
    data.context?.src === "queue";
  const useAlbumThumb =
    data.context?.src !== "collection" || data.context?.id === "favorites";
  const thumbImg = useAlbumThumb ? data.img : undefined;
  const isSquareThumb = () =>
    Boolean(
      useAlbumThumb &&
      thumbImg?.startsWith("/") &&
      music &&
      !getImage().includes("i.ytimg.com"),
    );

  function handleThumbnailLoad(e: Event) {
    const src = getImage();
    if (src.startsWith("blob:") || src.includes("/logo192.png")) {
      parent.classList.remove("ravel");
      return;
    }

    const img = e.target as HTMLImageElement;

    // YouTube returns a 120x90 image for deleted/unavailable video thumbnails on i.ytimg.com
    if (
      src.includes("i.ytimg.com") &&
      img.naturalWidth === 120 &&
      img.naturalHeight === 90
    ) {
      if (src.includes("vi_webp")) {
        setImage(src.replace(".webp", ".jpg").replace("vi_webp", "vi"));
        return;
      }
      // Only local collections can own library entries. Other contexts (e.g.
      // search queries, channels, playlists, albums) use arbitrary ids that
      // are not collection keys.
      if (data.context?.src === "collection") {
        removeFromCollection(data.context.id, [data.id]);
      }
      return;
    }

    parent.classList.remove("ravel");
  }

  function handleThumbnailError() {
    getCachedThumbnailUrl(data.id, music, thumbImg).then((cached) => {
      if (cached) {
        setImage(cached);
        parent.classList.remove("ravel");
        return;
      }
      const src = getImage();
      // 1. If custom album img failed, fall back to the video's YouTube thumbnail
      if (thumbImg && src.includes(thumbImg) && data.id) {
        setImage(generateImageUrl(data.id, "mq", music));
        return;
      }
      // 2. If webp failed, fall back to jpg
      if (src.includes("vi_webp")) {
        setImage(src.replace(".webp", ".jpg").replace("vi_webp", "vi"));
        return;
      }
      // 3. Final fallback to logo
      setImage("/logo192.png");
      parent.classList.remove("ravel");
    });
  }

  if (config.loadImage && !isAlbum) {
    setImage(generateImageUrl(thumbImg || data.id, "mq", music));
    getCachedThumbnailUrl(data.id, music, thumbImg).then((cached) => {
      if (cached) setImage(cached);
    });
  }

  function openActionsMenu() {
    const isDiffItem = store.actionsMenu?.id !== data.id;
    if (store.actionsMenu) {
      setStore("actionsMenu", undefined);
    }
    if (isDiffItem) {
      setStore("actionsMenu", {
        ...data,
        artists: data.artists,
      });
    }
  }

  return (
    <a
      class="streamItem card card--interactive"
      classList={{
        ravel: config.loadImage && !isAlbum,
        marked: data.mark?.get(data.id),
        delete: data.removeMode,
      }}
      href={hostResolver("/watch?v=" + data.id)}
      ref={parent}
      onclick={(e) => {
        e.preventDefault();

        const target = e.target as HTMLElement | null;
        if (
          target?.classList.contains("ri-more-2-fill") ||
          target?.closest(".ri-more-2-fill")
        ) {
          openActionsMenu();
          return;
        }

        if (data.removeMode) {
          setQueueStore("list", (list) => {
            const index = list.findIndex(
              (item) =>
                item.id === data.id &&
                item.context?.id === data.context?.id &&
                item.context?.src === data.context?.src,
            );
            if (index !== -1) {
              const newList = [...list];
              newList.splice(index, 1);
              return newList;
            }
            return list;
          });
          return;
        }

        if (data.mark?.mode()) {
          data.mark.set(data.id);
          return;
        }

        if (playerStore.stream.id) {
          setQueueStore("history", (h) => [{ ...playerStore.stream }, ...h]);
        }

        setPlayerStore("stream", {
          id: data.id,
          title: data.title,
          author: data.author || "",
          duration: data.duration,
          authorId: data.authorId || "",
          artists: data.artists,
          albumId: data.albumId,
          albumTitle: data.albumTitle,
          img: data.img,
        });

        if (data.albumId) setPlayerStore("stream", "albumId", data.albumId);
        else if (playerStore.stream.albumId)
          setPlayerStore("stream", "albumId", undefined);

        setPlayerStore("context", {
          id: data.context?.id || "",
          src: data.context?.src || "",
        });

        const isPortrait = matchMedia("(orientation:portrait)").matches;

        if (isPortrait) {
          setNavStore("player", "state", Boolean(config.watchMode));

          if (config.watchMode) navStore.player.ref?.scrollIntoView();
        }

        if (
          config.contextualFill &&
          (data.context?.src === "collection" ||
            data.context?.src === "playlists") &&
          data.context?.id !== "history"
        ) {
          const collectionItems =
            data.context.src === "collection"
              ? getCollectionItems(data.context.id)
              : listStore.list;
          const currentIndex = collectionItems.findIndex(
            (item) => item.id === data.id,
          );
          if (currentIndex !== -1) {
            const zigzagQueue: TrackItem[] = [];
            let left = currentIndex - 1;
            let right = currentIndex + 1;
            const len = collectionItems.length;

            const historyIds = new Set(queueStore.history.map((i) => i.id));

            while (left >= 0 || right < len) {
              if (right < len) {
                const item = collectionItems[right++];
                if (!historyIds.has(item.id)) zigzagQueue.push(item);
              }
              if (left >= 0) {
                const item = collectionItems[left--];
                if (!historyIds.has(item.id)) zigzagQueue.push(item);
              }
            }
            setQueueStore("list", zigzagQueue);
          }
        }

        player(data.id);

        setQueueStore("list", (list) => {
          const index = list.findIndex(
            (item) =>
              item.id === data.id &&
              item.context?.id === data.context?.id &&
              item.context?.src === data.context?.src,
          );
          if (index !== -1) {
            const newList = [...list];
            newList.splice(index, 1);
            return newList;
          }
          return list;
        });
      }}
      oncontextmenu={(e) => {
        e.preventDefault();

        if (data.mark?.mode()) {
          data.mark.set(data.id);
          return;
        }

        openActionsMenu();
      }}
    >
      <span>
        <Show when={!isAlbum && config.loadImage} fallback={data.duration}>
          <img
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
            width={isSquareThumb() ? 64 : 120}
            height={isSquareThumb() ? 64 : 68}
            alt={data.title}
            onerror={handleThumbnailError}
            onload={handleThumbnailLoad}
            src={getImage()}
          />
          <p class="duration">{data.duration}</p>
        </Show>
      </span>
      <div class="metadata">
        <p class="title" title={data.title}>
          {data.title}
        </p>
        <div class="avu">
          <p class="author truncate">{getTrackAuthor(data)}</p>
          <Show when={!isAlbum}>
            <p class="viewsXuploaded truncate">{data.subtext}</p>
          </Show>
        </div>
      </div>
      <Show when={data.draggable}>
        <i aria-label="Drag" class="ri-draggable"></i>
      </Show>
      <Show when={!data.draggable && !data.inQueue}>
        <i
          aria-label="More"
          class="ri-more-2-fill"
          onclick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openActionsMenu();
          }}
        ></i>
      </Show>
    </a>
  );
}
