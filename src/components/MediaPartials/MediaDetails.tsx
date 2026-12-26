import { store, setStore, getList } from "@stores";
import { hostResolver, isTopicAuthor, stripTopic } from "@utils";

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
          void getList(authorId, isTopicAuthor(author) ? "artist" : "channel");
        }}
      >
        {stripTopic(store.player.stream.author ?? "")}
      </p>
    </div>
  );
}
