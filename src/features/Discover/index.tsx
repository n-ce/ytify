import { lazy, onSettled } from "solid-js";
import "./Discover.css";
import { setStore, t } from "@stores";
import HeaderActions from "@components/HeaderActions";
import HeaderNav from "@components/HeaderNav";

const Featured = lazy(() => import("./Featured"));
const Community = lazy(() => import("./Community"));

export default function Discover() {
  let discoverRef!: HTMLElement;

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

      <Featured />

      <div class="discover-section">
        <h3>{t("discover_from_community")}</h3>
        <Community />
      </div>
    </section>
  );
}
