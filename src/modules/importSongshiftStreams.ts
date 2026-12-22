import { setListStore, setStore } from "@stores";
import { convertSStoHHMMSS } from "@utils";
import { addToCollection } from "@modules/library";

type songshift = Record<"track" | "album" | "artist" | "service", string>[];

export default async function (e: File) {
  const songshiftData = JSON.parse(await e.text()) as songshift;
  if (!Array.isArray(songshiftData)) {
    setStore((s) => {
      s.snackbar = "Incompatible Database!";
    });
    return;
  }
  const piped = "https://api.piped.private.coffee";
  const getMetadata = async (
    seed: string,
    src = "songshift",
  ): Promise<void | (TrackItem & { src: string })> =>
    await fetch(
      `${piped}/search?q=${encodeURIComponent(seed)}&filter=music_songs`,
    )
      .then((res) => res.json())
      .then((data) => {
        if ("items" in data && data.items.length > 0) return data.items[0];
        else throw new Error("insufficient data");
      })
      .then((metadata) => ({
        id: metadata.url.substring(9),
        title: metadata.title,
        author: metadata.uploaderName + " - Topic",
        duration: convertSStoHHMMSS(metadata.duration),
        authorId: metadata.uploaderUrl?.slice(9),
        src,
      }))
      .catch((e) => {
        console.error(e);
        setStore((s) => {
          s.snackbar = "Failed to import " + seed;
        });
        return;
      });

  const promises = songshiftData.map((s) =>
    getMetadata(`${s.track} ${s.artist}`, s.service),
  );

  setListStore((s) => {
    s.isLoading = true;
  });

  await Promise.all(promises)
    .then((d) => {
      const imports = d.filter(Boolean).map((v) => ({
        id: v?.id,
        title: v?.title,
        author: v?.author,
        duration: v?.duration,
        authorId: v?.authorId,
      })) as (TrackItem & { src: string })[];

      const groupedBySource = imports.reduce(
        (acc, track) => {
          const { src, ...rest } = track;
          if (!acc[src]) {
            acc[src] = [];
          }
          acc[src].push(rest as TrackItem);
          return acc;
        },
        {} as Record<string, TrackItem[]>,
      );

      for (const src in groupedBySource)
        addToCollection(src, groupedBySource[src]);

      setStore((s) => {
        s.snackbar = "The Songshift streams have been imported";
      });
    })
    .finally(() => {
      setListStore((s) => {
        s.isLoading = false;
      });
    });
}
