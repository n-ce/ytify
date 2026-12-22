import { store, setStore, updateParam } from "@stores";
import { player, applyMetadata } from "@modules/playback";
import { stripTopic } from "@utils";

export default function () {
  setStore((s) => {
    s.player.status = "Loading music information...";
  });

  const { stream, audio } = store.player;
  const { author, id, title } = stream;

  fetch(
    `https://fast-saavn-nine.vercel.app/api?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(stripTopic(author))}&duration=${encodeURIComponent(stream.duration)}`,
  )
    .then(async (res) => {
      if (!res.ok) {
        return res.text().then((text) => {
          throw new Error(text);
        });
      }
      return res.text();
    })
    .then((trimmedDownloadUrl) => {
      if (!trimmedDownloadUrl)
        throw new Error("Music stream not found in JioSaavn results");

      const baseUrl = "https://aac.saavncdn.com/";
      const desiredBitrateSuffix =
        {
          worst: "12",
          low: "48",
          medium: "160",
          high: "320",
        }[store.config.quality] || "320";
      const fullDownloadUrl = `${baseUrl}${trimmedDownloadUrl}_${desiredBitrateSuffix || "96"}.mp4`;

      setStore((s) => {
        s.player.data = { ...stream, downloadUrl: fullDownloadUrl };
      });

      applyMetadata(stream);

      delete audio.dataset.retried;
      audio.src = fullDownloadUrl;
      if (store.player.saveProgress) {
        updateParam("s", id);
      }
    })
    .catch((e) => {
      setStore((s) => {
        s.player.status = e.message || e.error || "JioSaavn Playback Failure";
      });
      setStore((s) => {
        s.useSaavn = false;
      });
      player(id);
    });
}
