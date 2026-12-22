import { Accessor, For, Show, lazy } from "solid-js";
import { store, setStore, loadAll, t } from "@stores";
import StreamItem from "@components/StreamItem";
import { getCollection, metaUpdater, saveCollection } from "@modules/library";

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
    _.items !== undefined ? _.items : (store.list.list as TrackItem[]);

  const handleReorder = (newList: TrackItem[]) => {
    setStore((s) => {
      s.list.list = newList as YTItem[];
    });

    if (store.list.type === "collection") {
      const collectionId = store.list.id;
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
      when={!store.list.isLoading}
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
                    type: "video",
                    context: {
                      id: store.list.name || store.list.id,
                      src: store.list.type as Context,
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
                  type: "video",
                  context: {
                    id: store.list.name || store.list.id,
                    src: store.list.type as Context,
                  },
                }}
                draggable={true}
                mark={_.mark}
              />
            )}
          </SortableList>
        </Show>
        <Show
          when={store.list.type === "playlists" && store.list.hasContinuation}
        >
          <button class="loadAllBtn" onClick={loadAll}>
            {t("list_load_all")}
          </button>
        </Show>
      </div>
    </Show>
  );
}
