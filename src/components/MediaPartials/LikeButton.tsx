import { playerStore, store } from "@stores";
import {
  addToCollection,
  getCollection,
  removeFromCollection,
} from "@modules/library";
import { createSignal } from "solid-js";
import { isTopicAuthor } from "@utils";

export default function () {
  const item = () => store.actionsMenu || playerStore.stream;
  const isMusic = () => isTopicAuthor(item().author);
  const collection = () => (isMusic() ? "favorites" : "liked");
  const icon = () => (isMusic() ? "ri-heart" : "ri-thumb-up");

  const [isLiked, setIsLiked] = createSignal(() =>
    item().id ? getCollection(collection()).includes(item().id) : false,
  );

  return (
    <i
      aria-label={`${collection()}`}
      class={`${icon()}-${isLiked() ? "fill" : "line"}`}
      onClick={async (e) => {
        e.stopPropagation();
        if (isLiked()) removeFromCollection(collection(), [item().id]);
        else addToCollection(collection(), [item()]);

        setIsLiked(!isLiked());
      }}
    ></i>
  );
}
