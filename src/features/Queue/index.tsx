import { onSettled, Show } from "solid-js";
import "./Queue.css";
import {
  queueStore,
  setNavStore,
  t,
  setQueueStore,
  totalQueueDuration,
} from "@stores";
import List from "./List";
import Dropdown from "./Dropdown";
import HeaderNav from "@components/HeaderNav";

export default function () {
  let queueSection!: HTMLDivElement;

  onSettled(() => {
    setNavStore((s) => {
      s.queue.ref = queueSection;
    });
    queueSection.scrollIntoView();
  });

  const scrollToTop = () => {
    queueSection.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <section class="queueSection" ref={queueSection}>
      <header class="sticky-bar">
        <HeaderNav
          title={
            <p onClick={scrollToTop} style={{ cursor: "pointer" }}>
              {queueStore.list.length === 0
                ? t("nav_queue")
                : totalQueueDuration(queueStore.list)}
            </p>
          }
          extra={
            <Show when={queueStore.list.length > 0}>
              <span
                class="header-nav-badge queue-duration-badge"
                onClick={scrollToTop}
                style={{ cursor: "pointer" }}
              >
                {totalQueueDuration(queueStore.list)}
              </span>
            </Show>
          }
        />
        <div class="right-group">
          <i
            class="ri-shuffle-line"
            aria-label={t("queue_shuffle")}
            onClick={() => {
              setQueueStore((s) => {
                const shuffled = [...s.list];
                for (let i = shuffled.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1));
                  [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                }
                s.list = shuffled;
              });
            }}
          ></i>

          <i
            class={[
              "ri-indeterminate-circle-line",
              {
                on: queueStore.removeMode,
              },
            ]}
            aria-label={t("queue_remove_mode")}
            onClick={() => {
              setQueueStore((s) => {
                s.removeMode = !s.removeMode;
              });
            }}
          ></i>
        </div>

        <Dropdown />
      </header>

      <Show
        when={!queueStore.isLoading}
        fallback={<i class="ri-loader-3-line loading-spinner"></i>}
      >
        <List />
      </Show>
    </section>
  );
}
