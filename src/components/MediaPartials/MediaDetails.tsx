import { store, setStore, getList } from "@stores";
import { isTopicAuthor, stripTopic } from "@utils";

export default function () {
  const isNavidrome = () => store.player.stream.id.startsWith("nd:");

  return (
    <div class="mediaDetails">
      <a
        id="title"
        onClick={(e) => {
          e.preventDefault();
          if (!store.player.stream.id) return;
          setStore((s) => {
            s.actionsMenu = store.player.stream;
          });
        }}
      >
        {store.player.status || store.player.stream.title}
      </a>
      <p
        id="author"
        class={{ clickable: Boolean(store.player.stream.authorId) }}
        onClick={() => {
          const { authorId, author } = store.player.stream;
          if (!authorId) return;
          setStore((s) => {
            s.list.name = isTopicAuthor(author)
              ? "Artist - " + stripTopic(author)
              : "";
          });
          void getList(
            authorId,
            isTopicAuthor(author) || isNavidrome() ? "artist" : "channel",
          );
        }}
      >
        {stripTopic(store.player.stream.author ?? "")}
      </p>
    </div>
  );
}
