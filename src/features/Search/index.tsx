import { onSettled, Show, lazy } from "solid-js";
import "./Search.css";
import Results from "./Results";
import Input from "./Input";
import { store, setStore, t } from "@stores";
import Filters from "./Filters";
import HeaderNav from "@components/HeaderNav";
import HeaderActions from "@components/HeaderActions";

const About = lazy(() => import("./About"));

export default function () {
  let searchRef!: HTMLElement;

  onSettled(() => {
    setStore((s) => {
      s.nav.search.ref = searchRef;
    });
    searchRef.scrollIntoView();
  });

  return (
    <section class="search" ref={searchRef}>
      <header class="sticky-bar">
        <HeaderNav title={<p>{t("nav_search")}</p>} />
        <HeaderActions />
      </header>

      <form class="superInputContainer">
        <Input />
      </form>
      <Filters />

      <Show
        when={
          store.search.isLoading ||
          store.search.query ||
          store.search.results.length > 0
        }
        fallback={<About />}
      >
        <Results />
      </Show>
    </section>
  );
}
