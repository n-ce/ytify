import { playerStore } from "@stores";
import { hostResolver, getTrackAuthor } from "@utils";

export default function () {
  return (
    <div class="mediaDetails">
      <a
        id="title"
        href={hostResolver(`/watch?v=${playerStore.stream.id}`)}
        target="_blank"
      >
        {playerStore.status || playerStore.stream.title}
      </a>
      <p id="author">{getTrackAuthor(playerStore.stream)}</p>
    </div>
  );
}
