import { setPlayerStore, playerStore } from "@stores";

export default function () {
  let imgRef!: HTMLImageElement;

  function handler() {
    setPlayerStore((s) => {
      s.mediaArtwork = imgRef.src
        .replace("maxres", "mq")
        .replace(".webp", ".jpg")
        .replace("vi_webp", "vi");
    });
  }

  return (
    <img
      ref={imgRef}
      class={{ "is-music": Boolean(playerStore.isMusic) }}
      src={playerStore.mediaArtwork}
      crossorigin="anonymous"
      alt={"Media Artwork for " + playerStore.stream.title}
      onLoad={() => {
        if (imgRef.naturalWidth === 120) handler();
      }}
      onError={() => {
        if (imgRef.src.includes("max")) handler();
      }}
    />
  );
}
