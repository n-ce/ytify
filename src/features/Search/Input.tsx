import { For, onSettled, Show } from "solid-js";
import {
  store,
  setStore,
  clearSuggestions,
  getSearchResults,
  getSearchSuggestions,
  t,
} from "@stores";
import { idFromURL } from "@utils";
import { player } from "@modules/playback";

export default function () {
  let superInput!: HTMLInputElement;
  let blurTimeout: ReturnType<typeof setTimeout> | undefined;

  onSettled(() => {
    void getSearchResults();
  });

  function textToSearch(text: string) {
    superInput.blur();
    clearSuggestions();
    setStore((s) => {
      s.search.page = 1;
      s.search.results = [];
      s.search.query = text;
    });
    getSearchResults(true);
  }

  return (
    <>
      <input
        value={store.search.query}
        placeholder={t("search_placeholder")}
        type="search"
        ref={superInput}
        class="superInput"
        autocomplete="off"
        onPaste={async (e) => {
          const pastedText = e.clipboardData?.getData("text");
          const id = idFromURL(pastedText || "");
          const separators = ["\n", " ", ","];
          const isBulk = separators.find((separator) =>
            pastedText?.includes(separator),
          );

          if (!store.config.searchBarLinkCapture) return;

          if (!id && isBulk) {
            const array = pastedText
              ?.split(isBulk)
              .map(idFromURL)
              .filter((s) => s?.length === 11);
            superInput.value = "";
            if (array?.length)
              await import("@modules/bulkCapture").then((mod) =>
                mod.default(array as string[]),
              );
            return;
          }

          if (id !== store.player.stream.id) {
            player(id);
            return;
          }
        }}
        onBlur={() => {
          // Deferred so a mousedown on a suggestion still lands, but cancelled by
          // onfocus so refocusing cannot be wiped by a stale timer.
          clearTimeout(blurTimeout);
          blurTimeout = setTimeout(clearSuggestions, 150);
        }}
        onFocus={() => {
          clearTimeout(blurTimeout);
          if (store.search.query) return;
          setStore((s) => {
            s.search.suggestions.data = [...s.drawer.recentSearches].reverse();
          });
        }}
        onInput={async (e) => {
          const { value } = e.target;
          setStore((s) => {
            s.search.query = value;
          });

          if (!value) {
            clearSuggestions();
            setStore((s) => {
              s.search.suggestions.data = [...s.drawer.recentSearches].reverse();
            });
            return;
          }

          getSearchSuggestions(value);
        }}
        onKeyDown={(e) => {
          const { data, index } = store.search.suggestions;

          if (e.key === "Enter") {
            e.preventDefault();
            textToSearch(data[index] || superInput.value);
            return;
          }

          if (e.key === "ArrowUp") {
            setStore((s) => {
              s.search.suggestions.index = index === -1 ? data.length - 1 : index - 1;
            });
          }

          if (e.key === "ArrowDown") {
            setStore((s) => {
              s.search.suggestions.index = index === data.length ? -1 : index + 1;
            });
          }

          document
            .querySelectorAll("li.hover")[0]
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }}
      />
      <Show
        when={
          store.config.searchSuggestions && store.search.suggestions.data.length > 0
        }
      >
        <ul class="suggestions">
          <For each={store.search.suggestions.data}>
            {(item, index) => (
              <li
                class={{
                  hover: index() === store.search.suggestions.index,
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  textToSearch(item);
                }}
                onClick={() => {
                  textToSearch(item);
                }}
              >
                {item}
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}
