import { lazy } from "solid-js";
import { store, setStore, groupQueueByAuthor } from "@stores";
import StreamItem from "@components/StreamItem";

const SortableList = lazy(() => import("@modules/sortable"));

export default function (props: { removeMode: boolean }) {
  return (
    <div id="queuelist">
      <SortableList
        items={store.queue.list}
        setItems={(items: TrackItem[]) => {
          let newList = items;
          if (store.config.authorGrouping)
            newList = groupQueueByAuthor(newList);
          setStore((s) => {
            s.queue.list = newList;
          });
        }}
        idField="id"
        animation={150}
        handle=".ri-draggable"
      >
        {(item: TrackItem) => (
          <StreamItem
            id={item.id}
            title={item.title}
            author={item.author}
            duration={item.duration}
            authorId={item.authorId}
            img={item.img}
            albumId={item.albumId}
            albumTitle={item.albumTitle}
            audioMeta={item.audioMeta}
            type={item.id.startsWith("nd:") ? "song" : "video"}
            draggable={true}
            removeMode={props.removeMode}
            context={item.context}
            inQueue={true}
          />
        )}
      </SortableList>
    </div>
  );
}
