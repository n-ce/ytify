import {
  onSettled,
  createEffect,
  For,
  createSignal,
  Show,
  lazy,
} from "solid-js";
import "./Settings.css";
import {
  store,
  t,
  setStore,
  updateLang,
  closeSubView,
  setConfig,
  setPlayerBackground,
} from "@stores";
import { PanelRatio, type CachingMode, type PlayerBackground } from "@config";
import { Selector } from "@components/Selector.tsx";
import {
  setCachingMode,
  deleteCollection,
  getCollection,
} from "@modules/library";
import { quickSwitch } from "@modules/playback";
import { themer, applyPanelRatio } from "@modules/theme";
import Dropdown from "./Dropdown";

const NavidromeSettings = lazy(() => import("./NavidromeSettings"));
const InvidiousSettings = lazy(() => import("./InvidiousSettings"));

export default function () {
  let settingsSection!: HTMLDivElement;
  const isPWA = matchMedia("(display-mode: standalone)").matches;
  const [showInvidious, setShowInvidious] = createSignal(
    Boolean(store.config.invidiousInstance),
  );

  onSettled(() => {
    setStore((s) => {
      s.nav.settings.ref = settingsSection;
    });
    settingsSection.scrollIntoView();
  });

  createEffect(
    () => undefined,
    () => {
      void updateLang();
    },
  );

  const Toggle = (props: {
    name: string;
    checked: boolean;
    onClick: (e: MouseEvent) => void;
  }) => (
    <span
      role="checkbox"
      aria-checked={props.checked ? "true" : "false"}
      tabindex="0"
      onClick={(e) => {
        props.onClick(e);
      }}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          props.onClick(e as unknown as MouseEvent);
        }
      }}
    >
      <label>{t(props.name as TranslationKeys)}</label>
      <i class={props.checked ? "ri-toggle-fill" : "ri-toggle-line"} />
    </span>
  );

  return (
    <section ref={settingsSection} class="settingsSection">
      <header>
        <p>{t("nav_settings")}</p>
        <i
          aria-label={t("close")}
          class="ri-close-large-line"
          onClick={closeSubView}
        ></i>
        <Dropdown />
      </header>
      <div>
        {/* App Settings */}
        <Selector
          label="settings_language"
          id="languageSelector"
          onChange={(e) => {
            setConfig("language", e.target.value);
            setStore((s) => {
              s.locale = e.target.value;
              s.snackbar = t("settings_reload");
            });
          }}
          value={document.documentElement.lang}
        >
          <For each={Locales}>
            {(item) => (
              <option value={item}>
                {new Intl.DisplayNames(document.documentElement.lang, {
                  type: "language",
                }).of(item)}
              </option>
            )}
          </For>
        </Selector>

        <Show when={isPWA}>
          <Selector
            id="shareAction"
            label="settings_pwa_share_action"
            onChange={(e) => {
              setConfig("shareAction", e.target.value as "play" | "watch");
            }}
            value={store.config.shareAction}
          >
            <option value="play">{t("player_play_button")}</option>
            <option value="watch">{t("settings_pwa_watch")}</option>
          </Selector>
        </Show>

        {/* Playback Settings */}
        <Selector
          label="settings_audio_quality"
          id="qualityPreference"
          onChange={async (e) => {
            setConfig(
              "quality",
              e.target.value as "worst" | "low" | "medium" | "high",
            );
            quickSwitch();
          }}
          value={store.config.quality}
        >
          <option value="worst">{t("settings_quality_worst")}</option>
          <option value="low">{t("settings_quality_low")}</option>
          <option value="medium">{t("settings_quality_medium")}</option>
          <option value="high">{t("settings_quality_high")}</option>
        </Selector>

        <Toggle
          name="settings_stable_volume"
          checked={Boolean(store.config.stableVolume)}
          onClick={() => {
            setConfig("stableVolume", !store.config.stableVolume);
            quickSwitch();
          }}
        />

        <Toggle
          name="settings_watchmode"
          checked={Boolean(store.config.watchMode)}
          onClick={() => {
            setConfig("watchMode", store.config.watchMode ? "" : "144p");
          }}
        />

        <Toggle
          name="settings_sponsorblock"
          checked={Boolean(store.config.sponsorblock)}
          onClick={() => {
            setConfig("sponsorblock", !store.config.sponsorblock);
          }}
        />

        {/* Library Settings */}
        <Toggle
          name="settings_store_history"
          checked={store.config.history}
          onClick={() => {
            let configVal = !store.config.history;
            if (!configVal) {
              const db = getCollection("history") || [];
              const count = db.length;
              if (confirm(t("settings_clear_history", count.toString()))) {
                deleteCollection("history");
                configVal = false;
              } else return;
            }
            setConfig("history", configVal);
          }}
        />

        {/* Caching Settings */}
        <Selector
          label="settings_caching_mode"
          id="cachingModeSelector"
          onChange={(e) => setCachingMode(e.target.value as CachingMode)}
          value={store.config.cachingMode}
        >
          <option value="auto">{t("settings_caching_mode_auto")}</option>
          <option value="on-demand">
            {t("settings_caching_mode_on_demand")}
          </option>
          <option value="off">{t("settings_caching_mode_off")}</option>
        </Selector>

        {/* Search Settings */}
        <Toggle
          name="settings_link_capturing"
          checked={store.config.searchBarLinkCapture}
          onClick={() => {
            setConfig(
              "searchBarLinkCapture",
              !store.config.searchBarLinkCapture,
            );
          }}
        />

        <Toggle
          name="settings_display_suggestions"
          checked={store.config.searchSuggestions}
          onClick={() => {
            setConfig("searchSuggestions", !store.config.searchSuggestions);
            setStore((s) => {
              s.snackbar = t("settings_reload");
            });
          }}
        />

        <Toggle
          name="settings_save_recent_searches"
          checked={store.config.saveRecentSearches}
          onClick={() => {
            setConfig("saveRecentSearches", !store.config.saveRecentSearches);
          }}
        />

        {/* Personalize Settings */}
        <Toggle
          name="settings_load_images"
          checked={store.config.loadImage}
          onClick={() => {
            setConfig("loadImage", !store.config.loadImage);
            setStore((s) => {
              s.snackbar = t("settings_reload");
            });
          }}
        />

        <Selector
          label="settings_player_background"
          id="playerBackgroundSelector"
          onChange={(e) =>
            setPlayerBackground(e.target.value as PlayerBackground)
          }
          value={store.config.playerBackground}
        >
          <option value="none">{t("settings_bg_none")}</option>
          <option value="frost">{t("settings_bg_frost")}</option>
          <option value="frost-motion">{t("settings_bg_frost_motion")}</option>
          <option value="blur">{t("settings_bg_blur")}</option>
          <option value="blur-motion">{t("settings_bg_blur_motion")}</option>
        </Selector>

        <Selector
          label="settings_panel_ratio"
          onChange={(e) => {
            const val = e.target.value as PanelRatio;
            applyPanelRatio(val);
            setConfig("panelRatio", val);
          }}
          id="panelRatioSelector"
          value={store.config.panelRatio || "2:5"}
        >
          <option value="1:1">1:1 (Equal)</option>
          <option value="2:3">2:3 (Compact Player)</option>
          <option value="3:4">3:4 (Narrow Player)</option>
          <option value="1:2">1:2 (Slim Player)</option>
          <option value="2:5">2:5 (Ultra Slim)</option>
        </Selector>

        <Selector
          label="settings_theming_scheme"
          id="themeSelector"
          onChange={(e) => {
            const nextTheme = e.target.value as "auto" | "light" | "dark";
            setConfig("theme", nextTheme);
            themer(nextTheme);
          }}
          value={store.config.theme}
        >
          <option value="auto">{t("settings_theming_scheme_system")}</option>
          <option value="light">{t("settings_theming_scheme_light")}</option>
          <option value="dark">{t("settings_theming_scheme_dark")}</option>
        </Selector>

        <Toggle
          name="community_share_label"
          checked={Boolean(store.config.communityShare)}
          onClick={() => {
            setConfig("communityShare", !store.config.communityShare);
          }}
        />

        {/* Plugins */}
        <Toggle
          name="settings_navidrome_plugin"
          checked={Boolean(store.config.navidrome)}
          onClick={() => {
            setConfig("navidrome", !store.config.navidrome);
          }}
        />
        <div
          class={[
            "plugin-accordion",
            { open: Boolean(store.config.navidrome) },
          ]}
        >
          <div class="plugin-accordion-inner">
            <Show when={store.config.navidrome}>
              <NavidromeSettings />
            </Show>
          </div>
        </div>

        <Toggle
          name="settings_invidious_instance"
          checked={showInvidious()}
          onClick={() => {
            setShowInvidious(!showInvidious());
          }}
        />
        <div class={["plugin-accordion", { open: showInvidious() }]}>
          <div class="plugin-accordion-inner">
            <Show when={showInvidious()}>
              <InvidiousSettings />
            </Show>
          </div>
        </div>
      </div>
      <br />
      <br />
    </section>
  );
}
