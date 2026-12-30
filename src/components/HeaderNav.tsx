import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { store, setStore, setConfig, openSubView, t, getList } from "@stores";
import { fetchCollection } from "@modules/library";
import { stripTopic } from "@utils";

interface HeaderNavProps {
  title?: JSX.Element;
  extra?: JSX.Element;
}

export function handleNavClick(
  feature: "queue" | "search" | "discover" | "library" | "navidrome" | "list",
) {
  if (store.nav.active === feature) {
    store.nav[feature].ref?.scrollIntoView({ behavior: "smooth" });
  } else if (feature === "list") {
    if (store.drawer.lastList) {
      const { id, type, shared } = store.drawer.lastList;
      if (type === "collection") fetchCollection(id, shared);
      else getList(id, type as any);
    } else {
      openSubView("list");
    }
  } else {
    openSubView(feature);
  }
}

export default function HeaderNav(props: HeaderNavProps) {
  const listDisplayName = () => {
    if (store.list.showStreamsNumber) {
      const count = store.list.length || store.list.list?.length || 0;
      return t("list_streams_count", count.toString());
    }
    return store.list.name || t("nav_list");
  };

  return (
    <>
      <div class="header-title">{props.title}</div>

      <nav class="header-nav">
        <Show when={store.player.stream.id}>
          <button
            type="button"
            class="header-now-playing"
            onClick={() => setConfig("playerCompact", false)}
            title={`${store.player.stream.title}${store.player.stream.author ? ` — ${stripTopic(store.player.stream.author)}` : ""}`}
          >
            <span class="header-now-playing-title">
              {store.player.stream.title}
            </span>
            <Show when={store.player.stream.author}>
              <span class="header-now-playing-author">
                {stripTopic(store.player.stream.author)}
              </span>
            </Show>
          </button>
        </Show>

        <span
          class={["header-nav-item", { active: store.nav.active === "queue" }]}
          onClick={() => handleNavClick("queue")}
        >
          {t("nav_queue")}
        </span>
        <span
          class={["header-nav-item", { active: store.nav.active === "search" }]}
          onClick={() => handleNavClick("search")}
        >
          {t("nav_search")}
        </span>
        <span
          class={[
            "header-nav-item",
            { active: store.nav.active === "discover" },
          ]}
          onClick={() => handleNavClick("discover")}
        >
          {t("nav_discover")}
        </span>
        <span
          class={[
            "header-nav-item",
            { active: store.nav.active === "library" },
          ]}
          onClick={() => handleNavClick("library")}
        >
          {t("nav_library")}
        </span>
        <Show when={store.config.navidrome}>
          <span
            class={[
              "header-nav-item",
              { active: store.nav.active === "navidrome" },
            ]}
            onClick={() => handleNavClick("navidrome")}
          >
            {t("nav_navidrome")}
          </span>
        </Show>
        <Show when={store.nav.active === "list"}>
          <span
            class={[
              "header-nav-item header-nav-list",
              { active: store.nav.active === "list" },
            ]}
            onClick={() => {
              setStore((s) => {
                s.list.showStreamsNumber = !s.list.showStreamsNumber;
              });
            }}
            title={listDisplayName()}
          >
            {listDisplayName()}
          </span>
        </Show>

        <Show when={props.extra}>
          <div class="header-nav-extra">{props.extra}</div>
        </Show>
      </nav>
    </>
  );
}
