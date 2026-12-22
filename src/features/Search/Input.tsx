import { For, onSettled, Show } from "solid-js";
import {
  clearSuggestions,
  getSearchResults,
  getSearchSuggestions,
  playerStore,
  searchStore,
  setSearchStore,
  t,
} from "@stores";
import { idFromURL } from "@utils";
import { config, drawer } from "@config";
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
    setSearchStore((s) => {
      s.page = 1;
      s.results = [];
      s.query = text;
    });
    getSearchResults(true);
  }

  return (
    <>
      <input
        value={searchStore.query}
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

          if (!config.searchBarLinkCapture) return;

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

          if (id !== playerStore.stream.id) {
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
          if (searchStore.query) return;
          setSearchStore((s) => {
            s.suggestions.data = [...drawer.recentSearches].reverse();
          });
        }}
        onInput={async (e) => {
          const { value } = e.target;
          setSearchStore((s) => {
            s.query = value;
          });

          if (!value) {
            clearSuggestions();
            setSearchStore((s) => {
              s.suggestions.data = [...drawer.recentSearches].reverse();
            });
            return;
          }

          getSearchSuggestions(value);
        }}
        onKeyDown={(e) => {
          const { data, index } = searchStore.suggestions;

          if (e.key === "Enter") {
            e.preventDefault();
            textToSearch(data[index] || superInput.value);
            return;
          }

          if (e.key === "ArrowUp") {
            setSearchStore((s) => {
              s.suggestions.index = index === -1 ? data.length - 1 : index - 1;
            });
          }

          if (e.key === "ArrowDown") {
            setSearchStore((s) => {
              s.suggestions.index = index === data.length ? -1 : index + 1;
            });
          }

          document
            .querySelectorAll("li.hover")[0]
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }}
      />
      <Show
        when={
          config.searchSuggestions && searchStore.suggestions.data.length > 0
        }
      >
        <ul class="suggestions">
          <For each={searchStore.suggestions.data}>
            {(item, index) => (
              <li
                class={{
                  hover: index() === searchStore.suggestions.index,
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
