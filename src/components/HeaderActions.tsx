import { Show } from "solid-js";
import { store, t, openSubView } from "@stores";
import Dropdown from "@features/Library/Dropdown";

export default function HeaderActions() {
  return (
    <>
      <div class="right-group">
        <Show when={store.config.dbsync}>
          <i
            id="syncNow"
            class={{
              "ri-cloud-fill": store.syncState === "synced",
              "ri-loader-3-line loading-spinner": store.syncState === "syncing",
              "ri-cloud-off-fill":
                store.syncState === "dirty" || store.syncState === "error",
              error: store.syncState === "error",
            }}
            aria-label={
              store.syncState === "dirty" || store.syncState === "error"
                ? "Save to Cloud"
                : store.syncState === "synced"
                  ? "Import from Cloud"
                  : "Syncing"
            }
            onClick={() => {
              import("@modules/cloudSync").then(({ runSync }) => {
                runSync(store.config.dbsync, { force: true });
              });
            }}
          ></i>
        </Show>
        <Show when={store.nav.active !== "settings"}>
          <i
            class="ri-settings-line"
            aria-label={t("nav_settings")}
            onClick={() => openSubView("settings")}
          ></i>
        </Show>
      </div>

      <Dropdown />
    </>
  );
}
