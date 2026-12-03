import { setPlayerStore, playerStore } from "@stores";
import { generateImageUrl } from "@utils";

export default function () {
  let imgRef!: HTMLImageElement;

  function fallbackToVideo() {
    setPlayerStore(
      "mediaArtwork",
      imgRef.src
        .replace("maxres", "mq")
        .replace(".webp", ".jpg")
        .replace("vi_webp", "vi"),
    );
  }

  function handleError() {
    const { stream, isMusic } = playerStore;
    const src = imgRef.src;
    if (stream.img && src.includes(stream.img) && stream.id) {
      setPlayerStore(
        "mediaArtwork",
        generateImageUrl(stream.id, "maxres", Boolean(isMusic)),
      );
      return;
    }
    if (src.includes("maxres") || src.includes("vi_webp")) {
      fallbackToVideo();
      return;
    }
    if (!src.includes("/logo192.png")) {
      setPlayerStore("mediaArtwork", "/logo192.png");
    }
  }

  return (
    <img
      ref={imgRef}
      classList={{ "is-music": Boolean(playerStore.isMusic) }}
      src={playerStore.mediaArtwork}
      referrerpolicy="no-referrer"
      alt={"Media Artwork for " + playerStore.stream.title}
      onload={() => {
        if (imgRef.naturalWidth === 120) fallbackToVideo();
      }}
      onerror={handleError}
    />
  );
}
