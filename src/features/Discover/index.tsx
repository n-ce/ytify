import {
  createMemo,
  createSignal,
  lazy,
  Match,
  onSettled,
  Switch,
} from "solid-js";
import "./Discover.css";
import { setStore, t } from "@stores";
import ChoiceChips, { type ChoiceChipOption } from "@components/ChoiceChips";
import HeaderActions from "@components/HeaderActions";
import HeaderNav from "@components/HeaderNav";

const Featured = lazy(() => import("./Featured"));
const Community = lazy(() => import("./Community"));
const Recommended = lazy(() => import("./Recommended"));

type DiscoverTab = "featured" | "community" | "recommended";

export default function Discover() {
  let discoverRef!: HTMLElement;
  const [tab, setTab] = createSignal<DiscoverTab>("featured");

  const tabs = createMemo<ChoiceChipOption<DiscoverTab>[]>(() => [
    {
      value: "featured",
      label: t("hub_featured"),
      icon: "ri-star-fill",
    },
    {
      value: "recommended",
      label: t("discover_tab_recommended"),
      icon: "ri-compass-3-fill",
    },
    {
      value: "community",
      label: t("home_tab_community"),
      icon: "ri-user-heart-fill",
    },
  ]);

  onSettled(() => {
    setStore((s) => {
      s.nav.discover.ref = discoverRef;
    });
    discoverRef.scrollIntoView();
  });

  return (
    <section class="discover" ref={discoverRef}>
      <header class="sticky-bar">
        <HeaderNav title={<p>{t("nav_discover")}</p>} />
        <HeaderActions />
      </header>

      <ChoiceChips
        class="discover-tabs"
        options={tabs()}
        value={tab()}
        onSelect={setTab}
        name="discover-tabs"
        ariaLabel={t("nav_discover")}
      />

      <Switch fallback={<Featured />}>
        <Match when={tab() === "recommended"}>
          <Recommended />
        </Match>
        <Match when={tab() === "community"}>
          <Community />
        </Match>
      </Switch>
    </section>
  );
}
