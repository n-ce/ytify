import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "@stores";

interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  changes: string[];
}

interface EraConfig {
  id: string;
  label: string;
  subtitle: string;
  file: string;
}

const ERAS: ReadonlyArray<EraConfig> = [
  { id: "v9", label: "v9", subtitle: "2026", file: "/changelog/v9.json" },
  { id: "v8", label: "v8", subtitle: "2025–2026", file: "/changelog/v8.json" },
  { id: "v7", label: "v7", subtitle: "2024–2025", file: "/changelog/v7.json" },
  { id: "v6", label: "v6", subtitle: "2023–2024", file: "/changelog/v6.json" },
  {
    id: "v1-5",
    label: "v1–5",
    subtitle: "2022–2023",
    file: "/changelog/v1-5.json",
  },
];

const eraCache = new Map<string, ChangelogEntry[]>();

export default function Changelog() {
  const [openEra, setOpenEra] = createSignal<string | null>("v9");
  const [entriesByEra, setEntriesByEra] = createSignal<
    Record<string, ChangelogEntry[]>
  >(Object.fromEntries(eraCache.entries()));
  const [loadingEra, setLoadingEra] = createSignal<string | null>(null);
  const [errorEra, setErrorEra] = createSignal<string | null>(null);

  const loadEra = async (era: EraConfig) => {
    if (eraCache.has(era.id)) {
      const cached = eraCache.get(era.id);
      if (cached) {
        setEntriesByEra((prev) =>
          prev[era.id] ? prev : { ...prev, [era.id]: cached },
        );
      }
      return;
    }

    setLoadingEra(era.id);
    setErrorEra((prev) => (prev === era.id ? null : prev));

    try {
      const res = await fetch(era.file);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ChangelogEntry[];
      const list = Array.isArray(data) ? data : [];
      eraCache.set(era.id, list);
      setEntriesByEra((prev) => ({ ...prev, [era.id]: list }));
    } catch {
      setErrorEra(era.id);
    } finally {
      setLoadingEra((prev) => (prev === era.id ? null : prev));
    }
  };

  const toggleEra = (era: EraConfig) => {
    if (openEra() === era.id) {
      setOpenEra(null);
      return;
    }
    setOpenEra(era.id);
    void loadEra(era);
  };

  onSettled(() => {
    const initial = ERAS[0];
    if (initial) void loadEra(initial);
  });

  return (
    <div class="homeTabPanel">
      <div class="changelogAccordion">
        <For each={ERAS}>
          {(era) => {
            const isOpen = () => openEra() === era.id;
            const entries = () => entriesByEra()[era.id] ?? [];
            const isLoading = () => loadingEra() === era.id;
            const hasError = () => errorEra() === era.id;

            return (
              <div class={["changelogEra", { open: isOpen() }]}>
                <button
                  type="button"
                  class="changelogEraHeader"
                  aria-expanded={isOpen() ? "true" : "false"}
                  aria-controls={`changelog-panel-${era.id}`}
                  onClick={() => toggleEra(era)}
                >
                  <span class="changelogEraTitle">{era.label}</span>
                  <small class="changelogEraSubtitle">{era.subtitle}</small>
                  <i
                    class="ri-arrow-right-s-line changelogEraChevron"
                    aria-hidden="true"
                  />
                </button>

                <Show when={isOpen()}>
                  <div
                    id={`changelog-panel-${era.id}`}
                    class="changelogList"
                    role="region"
                    aria-label={era.label}
                  >
                    <Show
                      when={!isLoading()}
                      fallback={
                        <div class="loading-container">
                          <i class="ri-loader-3-line loading-spinner" />
                        </div>
                      }
                    >
                      <Show
                        when={!hasError() && entries().length > 0}
                        fallback={
                          <div class="fallback-card">
                            <p class="fallback">{t("changelog_error")}</p>
                          </div>
                        }
                      >
                        <For each={entries()}>
                          {(entry) => (
                            <article class="changelogEntry">
                              <div>
                                <div class="changelogEntryHead">
                                  <span class="changelogTitle">
                                    {entry.version}
                                  </span>
                                  <small class="changelogDate">
                                    {entry.date}
                                  </small>
                                </div>
                                <p class="changelogHeadline">{entry.title}</p>
                                <Show when={entry.changes.length > 0}>
                                  <ul class="changelogBody">
                                    <For each={entry.changes}>
                                      {(item) => <li>{item}</li>}
                                    </For>
                                  </ul>
                                </Show>
                              </div>
                            </article>
                          )}
                        </For>
                      </Show>
                    </Show>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
