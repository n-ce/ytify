import "./Queue.css";
import {
  setStore,
  t,
  addToQueue,
  queueStore,
  setQueueStore,
  groupQueueByAuthor,
} from "@stores";
import { config, setConfig } from "@config";

export default function Dropdown() {
  return (
    <details>
      <summary>
        <i aria-label="More Options" class="ri-more-2-fill"></i>
      </summary>
      <ul class="queuetools" onClick={(e) => e.stopPropagation()}>
        <li
          class={{ on: config.persistentShuffle }}
          onClick={(e) => {
            const val = !config.persistentShuffle;
            setConfig("persistentShuffle", val);
            (e.currentTarget as HTMLElement).classList.toggle("on");
          }}
        >
          {t("queue_persistent_shuffle")}
        </li>

        <li
          class={{ on: Boolean(config.durationFilter) }}
          onClick={(e) => {
            const val = config.durationFilter
              ? ""
              : prompt("Enter duration limit (e.g. 10:00)", "10:00");
            if (val !== null) {
              setConfig("durationFilter", val);
              addToQueue(queueStore.list, { replace: true });
              (e.currentTarget as HTMLElement).classList.toggle(
                "on",
                Boolean(val),
              );
            }
          }}
        >
          {t("queue_duration_filter")}
        </li>

        <li
          class={{ on: config.similarContent }}
          onClick={(e) => {
            setConfig("similarContent", !config.similarContent);
            setStore((s) => {
              s.snackbar = t("queue_change_notification");
            });
            (e.currentTarget as HTMLElement).classList.toggle("on");
          }}
        >
          {t("queue_similar_content")}
        </li>

        <li
          class={{ on: config.contextualFill }}
          onClick={(e) => {
            setConfig("contextualFill", !config.contextualFill);
            (e.currentTarget as HTMLElement).classList.toggle("on");
          }}
        >
          {t("queue_contextual_fill")}
        </li>

        <li
          class={{ on: config.authorGrouping }}
          onClick={(e) => {
            const authorGrouping = !config.authorGrouping;
            setConfig("authorGrouping", authorGrouping);
            (e.currentTarget as HTMLElement).classList.toggle("on");
            if (authorGrouping) {
              setQueueStore((s) => {
                s.list = groupQueueByAuthor(s.list);
              });
            }
          }}
        >
          {t("queue_author_grouping")}
        </li>

        <li
          onClick={() => {
            setQueueStore((s) => {
              s.list = [];
              s.history = [];
            });
          }}
        >
          {t("queue_clear")}
        </li>
      </ul>
    </details>
  );
}
