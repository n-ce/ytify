import { store, setStore } from "@stores";

export default function () {
  let imgRef!: HTMLImageElement;

  function handler() {
    setStore((s) => {
      s.player.mediaArtwork = imgRef.src
        .replace("maxres", "mq")
        .replace(".webp", ".jpg")
        .replace("vi_webp", "vi");
    });
  }

  return (
    <img
      ref={imgRef}
      class={{ "is-music": Boolean(store.player.isMusic) }}
      src={store.player.mediaArtwork}
      crossorigin="anonymous"
      alt={
        store.player.stream.title
          ? "Media Artwork for " + store.player.stream.title
          : "ytify"
      }
      onLoad={() => {
        if (imgRef.naturalWidth === 120) handler();
      }}
      onError={() => {
        if (imgRef.src.includes("max")) handler();
      }}
    />
  );
}
