import "./Queue.css";
import {
  store,
  setStore,
  setConfig,
  t,
  addToQueue,
  groupQueueByAuthor,
} from "@stores";

export default function Dropdown() {
  return (
    <details>
      <summary>
        <i aria-label="More Options" class="ri-more-2-fill"></i>
      </summary>
      <ul class="queuetools" onClick={(e) => e.stopPropagation()}>
        <li
          class={{ on: store.config.persistentShuffle }}
          onClick={() => {
            setConfig("persistentShuffle", !store.config.persistentShuffle);
          }}
        >
          {t("queue_persistent_shuffle")}
        </li>

        <li
          class={{ on: Boolean(store.config.durationFilter) }}
          onClick={() => {
            const val = store.config.durationFilter
              ? ""
              : prompt("Enter duration limit (e.g. 10:00)", "10:00");
            if (val !== null) {
              setConfig("durationFilter", val);
              addToQueue(store.queue.list, { replace: true });
            }
          }}
        >
          {t("queue_duration_filter")}
        </li>

        <li
          class={{ on: store.config.similarContent }}
          onClick={() => {
            setConfig("similarContent", !store.config.similarContent);
            setStore((s) => {
              s.snackbar = t("queue_change_notification");
            });
          }}
        >
          {t("queue_similar_content")}
        </li>

        <li
          class={{ on: store.config.contextualFill }}
          onClick={() => {
            setConfig("contextualFill", !store.config.contextualFill);
          }}
        >
          {t("queue_contextual_fill")}
        </li>

        <li
          class={{ on: store.config.authorGrouping }}
          onClick={() => {
            const authorGrouping = !store.config.authorGrouping;
            setConfig("authorGrouping", authorGrouping);
            if (authorGrouping) {
              setStore((s) => {
                s.queue.list = groupQueueByAuthor(s.queue.list);
              });
            }
          }}
        >
          {t("queue_author_grouping")}
        </li>

        <li
          onClick={() => {
            setStore((s) => {
              s.queue.list = [];
              s.queue.history = [];
            });
          }}
        >
          {t("queue_clear")}
        </li>
      </ul>
    </details>
  );
}
