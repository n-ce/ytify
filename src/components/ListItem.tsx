import { hostResolver, generateImageUrl } from "@utils";
import { store, setStore, getList } from "@stores";
import "./ListItem.css";
import { Show, createSignal } from "solid-js";

export default function (data: YTListItem) {
  const [getThumbnail, setThumbnail] = createSignal(
    generateImageUrl(data.img, "", data.type === "album"),
  );
  let img!: HTMLImageElement;

  function unravel() {
    img.parentElement!.classList.remove("ravel");
  }
  function handleError() {
    if (data.id.startsWith("nd:")) {
      unravel();
      setThumbnail("/logo/x192.png");
      return;
    }
    const src = getThumbnail();
    if (src.includes("vi_webp")) {
      setThumbnail(src.replace(".webp", ".jpg").replace("vi_webp", "vi"));
      return;
    }
    unravel();
    setThumbnail("/logo192.png");
  }

  const url = `/${data.type}/${data.id}`;
  const uploaderData = (data as YTPlaylistItem | YTAlbumItem).author || "";
  const stats =
    (data as YTChannelItem | YTArtistItem).subscribers ||
    (data as YTChannelItem | YTPlaylistItem).videoCount ||
    (data as YTAlbumItem).year ||
    "";

  return (
    <a
      class={
        "listItem card card--interactive " +
        (data.class ? `${data.class} ` : "") +
        (store.config.loadImage ? "ravel" : "")
      }
      href={hostResolver(url)}
      onClick={(e) => {
        e.preventDefault();
        setStore((s) => {
          s.list.img = data.img;
        });
        getList(data.id, data.type);
      }}
    >
      <Show when={store.config.loadImage}>
        <img
          ref={img}
          src={getThumbnail()}
          onError={handleError}
          onLoad={unravel}
        />
      </Show>
      <div>
        <p class="title truncate" title={data.name}>
          {data.name}
        </p>
        <p class="uData truncate">{uploaderData}</p>
        <p class="stats truncate">{stats}</p>
      </div>
    </a>
  );
}
