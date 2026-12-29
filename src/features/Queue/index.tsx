import { createSignal, onSettled, Show } from "solid-js";
import "./Queue.css";
import { store, setStore, t, totalQueueDuration, openSubView } from "@stores";
import { shuffle } from "@utils";
import List from "./List";
import Dropdown from "./Dropdown";
import HeaderNav from "@components/HeaderNav";

export default function () {
  let queueSection!: HTMLDivElement;
  const [removeMode, setRemoveMode] = createSignal(false);

  onSettled(() => {
    setStore((s) => {
      s.nav.queue.ref = queueSection;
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
              {store.queue.list.length === 0
                ? t("nav_queue")
                : totalQueueDuration(store.queue.list)}
            </p>
          }
          extra={
            <Show when={store.queue.list.length > 0}>
              <span
                class="header-nav-badge queue-duration-badge"
                onClick={scrollToTop}
                style={{ cursor: "pointer" }}
              >
                {totalQueueDuration(store.queue.list)}
              </span>
            </Show>
          }
        />
        <div class="right-group">
          <i
            class="ri-shuffle-line"
            aria-label={t("queue_shuffle")}
            onClick={() => {
              setStore((s) => {
                s.queue.list = shuffle(s.queue.list);
              });
            }}
          ></i>

          <i
            class={[
              "ri-indeterminate-circle-line",
              {
                on: removeMode(),
              },
            ]}
            aria-label={t("queue_remove_mode")}
            onClick={() => setRemoveMode((v) => !v)}
          ></i>
        </div>

        <Dropdown />
      </header>

      <Show
        when={!store.queue.isLoading}
        fallback={<i class="ri-loader-3-line loading-spinner"></i>}
      >
        <Show
          when={store.queue.list.length > 0}
          fallback={
            <div class="queue-empty card">
              <i class="ri-order-play-fill" />
              <p class="queue-empty-title">{t("queue_empty")}</p>
              <p class="queue-empty-hint">{t("queue_empty_hint")}</p>
              <div class="queue-empty-actions">
                <button
                  type="button"
                  class="choice-chip"
                  onClick={() => openSubView("search")}
                >
                  <i class="ri-search-2-line" />
                  {t("nav_search")}
                </button>
                <button
                  type="button"
                  class="choice-chip"
                  onClick={() => openSubView("library")}
                >
                  <i class="ri-archive-stack-line" />
                  {t("nav_library")}
                </button>
              </div>
            </div>
          }
        >
          <List removeMode={removeMode()} />
        </Show>
      </Show>
    </section>
  );
}
