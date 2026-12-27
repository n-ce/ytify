import { setStore, store } from "@stores";
import {
  addToCollection,
  getCollection,
  removeFromCollection,
} from "@modules/library";
import { createSignal } from "solid-js";
import { isTopicAuthor } from "@utils";

export default function () {
  const item = () => store.actionsMenu || store.player.stream;
  const isNavidrome = () => item().id.startsWith("nd:");
  const isMusic = () => isTopicAuthor(item().author) || isNavidrome();
  const collection = () => (isMusic() ? "favorites" : "liked");
  const icon = () => (isMusic() ? "ri-heart" : "ri-thumb-up");

  const [isLiked, setIsLiked] = createSignal(() => {
    const cur = item();
    if (!cur.id) return false;
    if (cur.id.startsWith("nd:")) return Boolean(cur.audioMeta?.starred);
    return getCollection(collection()).includes(cur.id);
  });

  return (
    <i
      aria-label={isNavidrome() ? "Star" : `${collection()}`}
      class={`${icon()}-${isLiked() ? "fill" : "line"}`}
      onClick={async (e) => {
        e.stopPropagation();
        const cur = item();
        if (!cur.id) return;
        const next = !isLiked();
        if (cur.id.startsWith("nd:")) {
          setIsLiked(next);
          try {
            const [{ setStarred }, { updateTrackStarredInMemory }] =
              await Promise.all([
                import("@modules/navidrome/client"),
                import("@modules/navidrome/indexDb"),
              ]);
            const rawId = cur.id.slice(3);
            await setStarred(rawId, next, "track");
            updateTrackStarredInMemory(rawId, next);
            setStore((s) => {
              if (s.player.stream.id === cur.id) {
                s.player.stream.audioMeta = {
                  ...s.player.stream.audioMeta,
                  starred: next,
                };
              }
              if (s.actionsMenu?.id === cur.id) {
                s.actionsMenu.audioMeta = {
                  ...s.actionsMenu.audioMeta,
                  starred: next,
                };
              }
            });
          } catch (err) {
            setIsLiked(!next);
            setStore((s) => {
              s.snackbar =
                err instanceof Error ? err.message : "Failed to update star";
            });
          }
          return;
        }
        if (isLiked()) removeFromCollection(collection(), [cur.id]);
        else addToCollection(collection(), [cur]);

        setIsLiked(next);
      }}
    ></i>
  );
}
