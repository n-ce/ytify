import { lazy } from "solid-js";
import { queueStore, setQueueStore, groupQueueByAuthor } from "@stores";
import { config } from "@config";
import StreamItem from "@components/StreamItem";

const SortableList = lazy(() => import("@modules/sortable"));

export default function () {
  return (
    <div id="queuelist">
      <SortableList
        items={queueStore.list}
        setItems={(items: TrackItem[]) => {
          let newList = items;
          if (config.authorGrouping) newList = groupQueueByAuthor(newList);
          setQueueStore("list", newList);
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
            artists={item.artists}
            albumId={item.albumId}
            albumTitle={item.albumTitle}
            img={item.img}
            subtext={item.subtext}
            type={item.artists?.length ? "song" : "video"}
            draggable={true}
            removeMode={queueStore.removeMode}
            context={item.context}
            inQueue={true}
          />
        )}
      </SortableList>
    </div>
  );
}
