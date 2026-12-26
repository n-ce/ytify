import "./About.css";
import { createSignal, lazy, Show } from "solid-js";
import { t } from "@stores";

const EasyUsageGuide = lazy(() => import("./EasyUsageGuide"));

export default function () {
  const [showGuide, setShowGuide] = createSignal(false);

  return (
    <div class="about">
      <img class="about-logo" src="/logo/icon.svg" alt="ytify" />
      {t("about_description")}
      <br />
      <button
        class="guideTrigger"
        type="button"
        aria-expanded={showGuide() ? "true" : "false"}
        onClick={() => setShowGuide(!showGuide())}
      >
        {t("about_learn_more")}
      </button>

      <Show when={showGuide()}>
        <EasyUsageGuide />
      </Show>
      <br />
      <p>
        {t("about_support_project")}&nbsp;
        <svg
          xmlns="http://www.w3.org/2000/svg"
          x="0"
          y="0px"
          width="2px"
          height="2px"
          viewBox="0 0 50 50"
        >
          <path
            fill="currentColor"
            d="M40.91,24.586l-10-22c-0.174-0.385-0.573-0.618-0.991-0.583c-0.42,0.034-0.774,0.329-0.884,0.736l-2.627,9.717 l-4.477-9.869c-0.174-0.384-0.562-0.615-0.99-0.584c-0.42,0.034-0.774,0.327-0.885,0.733l-12.02,44 c-0.119,0.438,0.07,0.901,0.463,1.128C8.654,47.956,8.828,48,9,48c0.259,0,0.515-0.1,0.708-0.293l9.828-9.828l-2.395,8.86 c-0.118,0.438,0.073,0.9,0.465,1.127c0.156,0.09,0.329,0.134,0.5,0.134c0.26,0,0.517-0.101,0.709-0.294l21.895-22 C41.002,25.411,41.083,24.965,40.91,24.586z M21.254,5.937l8.549,18.846L10.958,43.628L21.254,5.937z M20.053,43.625l2.321-8.585 l9.333-9.333c0.294-0.294,0.376-0.741,0.204-1.12l-4.236-9.339l0.047,0.013l2.519-9.316l8.564,18.84L20.053,43.625z"
          ></path>
        </svg>
        <b>animesh.5383@waicici</b>&nbsp;
      </p>
      <br />
      <p>
        {t("about_support_xmr")}&nbsp;
        <b style={{ "word-break": "break-all" }}>
          87BtajHDsoGD5acvkKgi2j385ZKUbJkH4QBoCQtFGgTARKWRAVEo28RLs1S3P3w6AgMkjcNLmSST7CLuxKFuzXciJiNBQqH
        </b>
      </p>
      <br />
      <p>
        {t("about_support_earth")}&nbsp;
        <a
          href="https://en.m.wikipedia.org/wiki/Individual_action_on_climate_change"
          target="_blank"
        >
          <b>{t("about_lifestyle_changes")}</b>
        </a>
      </p>
      <br />
      <span>
        <a href="https://t.me/ytifytg" target="_blank">
          [Join Our Community <i class="ri-user-heart-fill"></i> on Telegram]
        </a>

        <a href="https://github.com/n-ce/ytify" target="_blank">
          [Github]
        </a>
      </span>
      <br />
      <small>{Build}</small>
    </div>
  );
}
