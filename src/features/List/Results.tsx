import { Accessor, For, Show, lazy } from "solid-js";
import { listStore, loadAll, setListStore, t } from "@stores";
import StreamItem from "@components/StreamItem";
import { getCollection, metaUpdater, saveCollection } from "@modules/library";
import { isTrackMusic } from "@utils";

const SortableList = lazy(() => import("@modules/sortable"));

export default function Results(_: {
  draggable: boolean;
  items?: TrackItem[];
  mark?: {
    mode: Accessor<boolean>;
    set: (id: string) => void;
    get: (id: string) => boolean;
  };
}) {
  const items = () =>
    _.items !== undefined ? _.items : (listStore.list as TrackItem[]);

  const handleReorder = (newList: TrackItem[]) => {
    setListStore("list", newList as YTItem[]);

    if (listStore.type === "collection") {
      const collectionId = listStore.id;
      const fullCollection = getCollection(collectionId);

      // Since we load from the beginning, newList represents the start of the collection
      const newIds = newList.map((i) => i.id);
      const remainingIds = fullCollection.slice(newList.length);

      saveCollection(collectionId, [...newIds, ...remainingIds]);
      metaUpdater(collectionId);
    }
  };

  return (
    <Show
      when={!listStore.isLoading}
      fallback={<i class="ri-loader-3-line loading-spinner"></i>}
    >
      <div class="listContainer">
        <Show
          when={_.draggable}
          fallback={
            <For each={items()}>
              {(item) => (
                <StreamItem
                  {...{
                    ...item,
                    type:
                      (item as any).type ||
                      (isTrackMusic(item) ? "song" : "video"),
                    context: {
                      id: listStore.name || listStore.id,
                      src: listStore.type as Context,
                    },
                  }}
                  draggable={false}
                  mark={_.mark}
                />
              )}
            </For>
          }
        >
          <SortableList
            items={items()}
            setItems={handleReorder}
            idField="id"
            animation={150}
            handle=".ri-draggable"
          >
            {(item: TrackItem) => (
              <StreamItem
                {...{
                  ...item,
                  type:
                    (item as any).type ||
                    (isTrackMusic(item) ? "song" : "video"),
                  context: {
                    id: listStore.name || listStore.id,
                    src: listStore.type as Context,
                  },
                }}
                draggable={true}
                mark={_.mark}
              />
            )}
          </SortableList>
        </Show>
        <Show
          when={listStore.type === "playlists" && listStore.hasContinuation}
        >
          <button class="loadAllBtn" onclick={loadAll}>
            {t("list_load_all")}
          </button>
        </Show>
      </div>
    </Show>
  );
}
