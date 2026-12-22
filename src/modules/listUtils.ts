import { listStore, setListStore, setStore, t } from "@stores";
import { addToCollection, createCollection } from "@modules/library";

export function importList() {
  const { list, name } = listStore;
  const listTitle = prompt(t("list_set_title"), name);

  if (!listTitle) return;

  createCollection(listTitle);
  addToCollection(listTitle, list);

  setStore((s) => {
    s.snackbar = t("list_imported", listTitle);
  });
}

export function shareCollection(data: TrackItem[]) {
  setListStore((s) => {
    s.isLoading = true;
  });

  const payload = {
    collection: listStore.name,
    tracks: data.map(({ context, ...rest }) => rest),
  };

  fetch(location.origin + "/ss", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  })
    .then((res) => res.json())
    .then((res) => {
      const shareUrl = location.origin + "?si=" + res.timestamp;
      const type = "text/plain";
      const blob = new Blob([shareUrl], { type });
      const link = [new ClipboardItem({ [type]: blob })];
      navigator.clipboard.write(link);
      setStore((s) => {
        s.snackbar = "Collection link copied to clipboard!";
      });
    })
    .catch(() => {
      setStore((s) => {
        s.snackbar = "Failed to share collection.";
      });
    })
    .finally(() =>
      setListStore((s) => {
        s.isLoading = false;
      }),
    );
}
