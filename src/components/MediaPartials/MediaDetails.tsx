import { store } from "@stores";
import { hostResolver } from "@utils";

export default function () {
  return (
    <div class="mediaDetails">
      <a
        id="title"
        href={hostResolver(`/watch?v=${store.player.stream.id}`)}
        target="_blank"
      >
        {store.player.status || store.player.stream.title}
      </a>
      <p id="author">
        {store.player.stream.author?.replace("- Topic", "") ?? ""}
      </p>
    </div>
  );
}
