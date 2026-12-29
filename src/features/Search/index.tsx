import {
  createMemo,
  createSignal,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import "./Search.css";
import Results from "./Results";
import Input from "./Input";
import { store, setStore, t } from "@stores";
import Filters from "./Filters";
import ChoiceChips, { type ChoiceChipOption } from "@components/ChoiceChips";
import HeaderNav from "@components/HeaderNav";
import HeaderActions from "@components/HeaderActions";

const About = lazy(() => import("./About"));
const Changelog = lazy(() => import("./Changelog"));
const Community = lazy(() => import("./Community"));
const EasyUsageGuide = lazy(() => import("./EasyUsageGuide"));

type HomeTab = "about" | "guide" | "changelog" | "community";

export default function () {
  let searchRef!: HTMLElement;
  const [homeTab, setHomeTab] = createSignal<HomeTab>("about");

  const homeTabs = createMemo<ChoiceChipOption<HomeTab>[]>(() => [
    {
      value: "about",
      label: t("home_tab_about"),
      icon: "ri-information-line",
    },
    {
      value: "guide",
      label: t("about_learn_more"),
      icon: "ri-compass-3-line",
    },
    {
      value: "changelog",
      label: t("home_tab_changelog"),
      icon: "ri-signpost-line",
    },
    {
      value: "community",
      label: t("home_tab_community"),
      icon: "ri-user-heart-fill",
    },
  ]);

  onSettled(() => {
    setStore((s) => {
      s.nav.search.ref = searchRef;
    });
    searchRef.scrollIntoView();
  });

  const isSearching = () =>
    Boolean(
      store.search.isLoading ||
      store.search.query ||
      store.search.results.length > 0,
    );

  return (
    <section class="search" ref={searchRef}>
      <header class="sticky-bar">
        <HeaderNav title={<p>{t("nav_search")}</p>} />
        <HeaderActions />
      </header>

      <div class="searchDock">
        <form class="superInputContainer">
          <Input />
        </form>
        <Filters />
      </div>

      <Show
        when={isSearching()}
        fallback={
          <>
            <ChoiceChips
              class="homeTabs"
              options={homeTabs()}
              value={homeTab()}
              onSelect={setHomeTab}
              name="home-tabs"
              ariaLabel={t("nav_search")}
            />
            <Switch fallback={<About />}>
              <Match when={homeTab() === "guide"}>
                <EasyUsageGuide />
              </Match>
              <Match when={homeTab() === "changelog"}>
                <Changelog />
              </Match>
              <Match when={homeTab() === "community"}>
                <Community />
              </Match>
            </Switch>
          </>
        }
      >
        <Results />
      </Show>
    </section>
  );
}
