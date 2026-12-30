import { Show } from "solid-js";
import { store, openSubView, t, getList } from "@stores";
import { fetchCollection } from "@modules/library";

export default function NavBar() {
  return (
    <nav class="app-navbar">
      <i
        aria-label={t("nav_queue")}
        class={["ri-order-play-fill", { on: store.nav.active === "queue" }]}
        onClick={() => {
          if (store.nav.active === "queue") {
            store.nav.queue.ref?.scrollIntoView({ behavior: "smooth" });
          } else {
            openSubView("queue");
          }
        }}
      ></i>

      <i
        aria-label={t("nav_search")}
        class={[
          "ri-search-2-" + (store.nav.active === "search" ? "fill" : "line"),
          { on: store.nav.active === "search" },
        ]}
        onClick={() => {
          if (store.nav.active === "search") {
            store.nav.search.ref?.scrollIntoView({ behavior: "smooth" });
          } else {
            openSubView("search");
          }
        }}
      ></i>

      <i
        aria-label={t("nav_discover")}
        class={[
          "ri-compass-3-" + (store.nav.active === "discover" ? "fill" : "line"),
          { on: store.nav.active === "discover" },
        ]}
        onClick={() => {
          if (store.nav.active === "discover") {
            store.nav.discover.ref?.scrollIntoView({ behavior: "smooth" });
          } else {
            openSubView("discover");
          }
        }}
      ></i>

      <i
        aria-label={t("nav_library")}
        class={[
          "ri-archive-stack-" +
            (store.nav.active === "library" ? "fill" : "line"),
          { on: store.nav.active === "library" },
        ]}
        onClick={() => {
          if (store.nav.active === "library") {
            store.nav.library.ref?.scrollIntoView({ behavior: "smooth" });
          } else {
            openSubView("library");
          }
        }}
      ></i>

      <Show when={store.config.navidrome}>
        <i
          aria-label={t("nav_navidrome")}
          class={[
            "ri-server-" + (store.nav.active === "navidrome" ? "fill" : "line"),
            { on: store.nav.active === "navidrome" },
          ]}
          onClick={() => {
            if (store.nav.active === "navidrome") {
              store.nav.navidrome.ref?.scrollIntoView({ behavior: "smooth" });
            } else {
              openSubView("navidrome");
            }
          }}
        ></i>
      </Show>

      <i
        aria-label={t("nav_list")}
        class={[
          "ri-play-list-2-fill nav-list-btn",
          { on: store.nav.active === "list" },
        ]}
        onClick={() => {
          if (store.nav.active === "list") {
            store.nav.list.ref?.scrollIntoView({ behavior: "smooth" });
          } else if (store.drawer.lastList) {
            const { id, type, shared } = store.drawer.lastList;
            if (type === "collection") fetchCollection(id, shared);
            else getList(id, type as any);
          } else {
            openSubView("list");
          }
        }}
      ></i>
    </nav>
  );
}
