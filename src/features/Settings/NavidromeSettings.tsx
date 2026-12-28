import { createSignal, Show } from "solid-js";
import { setStore, t } from "@stores";
import {
  clearNavidromeConfig,
  computeSubsonicAuth,
  isMixedContentLocalHttp,
  isNavidromeConfigured,
  loadNavidromeConfig,
  normalizeServerUrl,
  saveNavidromeConfig,
} from "@modules/navidrome/config";
import { pingServer, startServerScan } from "@modules/navidrome/client";
import {
  clearNavidromeIndex,
  syncNavidromeIndex,
} from "@modules/navidrome/indexDb";
import type { NavidromeTranscodeFormat } from "@modules/navidrome/types";

export default function NavidromeSettings() {
  const initial = loadNavidromeConfig();

  const [url, setUrl] = createSignal(initial.url || "http://localhost:4533");
  const [username, setUsername] = createSignal(initial.username);
  const [password, setPassword] = createSignal("");
  const [showPw, setShowPw] = createSignal(false);
  const [transcodeFormat, setTranscodeFormat] =
    createSignal<NavidromeTranscodeFormat>(initial.transcodeFormat);
  const [maxBitRate, setMaxBitRate] = createSignal(initial.maxBitRate);
  const [scrobble, setScrobble] = createSignal(initial.scrobble);
  const [showBadge, setShowBadge] = createSignal(initial.showFormatBadge);
  const [lastIndexedAt, setLastIndexedAt] = createSignal(initial.lastIndexedAt);

  const [testing, setTesting] = createSignal(false);
  const [indexing, setIndexing] = createSignal(false);
  const [indexText, setIndexText] = createSignal("");
  const [status, setStatus] = createSignal<{
    kind: "ok" | "err" | "idle";
    msg: string;
  }>(
    isNavidromeConfigured(initial)
      ? {
          kind: "ok",
          msg: `${t("nd_connected")} • ${initial.serverType || "Navidrome"} ${initial.serverVersion}${initial.openSubsonic ? " (OpenSubsonic)" : ""}`,
        }
      : { kind: "idle", msg: "" },
  );

  function persistPrefs(
    patch: Partial<ReturnType<typeof loadNavidromeConfig>>,
  ) {
    const cur = loadNavidromeConfig();
    saveNavidromeConfig({ ...cur, ...patch });
  }

  async function handleTestAndSave(e: Event) {
    e.preventDefault();
    const cleanUrl = normalizeServerUrl(url());
    const cleanUser = username().trim();
    const current = loadNavidromeConfig();

    if (!cleanUrl || !cleanUser) {
      setStatus({ kind: "err", msg: "Enter server URL and username." });
      return;
    }

    const auth = password()
      ? computeSubsonicAuth(password())
      : current.salt && current.token
        ? { salt: current.salt, token: current.token }
        : null;

    if (!auth) {
      setStatus({ kind: "err", msg: "Enter password to connect." });
      return;
    }

    setTesting(true);
    setStatus({ kind: "idle", msg: "" });
    try {
      const candidate = {
        ...current,
        url: cleanUrl,
        username: cleanUser,
        salt: auth.salt,
        token: auth.token,
        transcodeFormat: transcodeFormat(),
        maxBitRate: maxBitRate(),
        scrobble: scrobble(),
        showFormatBadge: showBadge(),
      };
      const info = await pingServer(candidate);
      saveNavidromeConfig({
        ...candidate,
        serverType: info.type,
        serverVersion: info.serverVersion,
        openSubsonic: info.openSubsonic,
      });
      setUrl(cleanUrl);
      setPassword("");
      setStatus({
        kind: "ok",
        msg: `${t("nd_connected")} • ${info.type} ${info.serverVersion}${info.openSubsonic ? " (OpenSubsonic)" : ""}`,
      });
      setStore((s) => {
        s.snackbar = `${t("nd_connected")} • ${info.type} ${info.serverVersion}`;
      });
    } catch (err) {
      setStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : "Connection failed",
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleRebuildIndex() {
    if (!isNavidromeConfigured()) {
      setStatus({ kind: "err", msg: "Save a valid connection first." });
      return;
    }
    setIndexing(true);
    setIndexText(t("nd_syncing_index"));
    try {
      const snap = await syncNavidromeIndex((p) => {
        if (p.phase === "tracks") setIndexText(`Indexing audio: ${p.tracks}`);
        else if (p.phase === "albums")
          setIndexText(`Indexing albums: ${p.albums}`);
        else if (p.phase === "meta") setIndexText("Saving index...");
      });
      setLastIndexedAt(snap.lastIndexedAt);
      setIndexText(
        `${snap.tracks.length} audio • ${snap.albums.length} albums • ${snap.artists.length} artists`,
      );
    } catch (err) {
      setIndexText(err instanceof Error ? err.message : "Index sync failed");
    } finally {
      setIndexing(false);
    }
  }

  async function handleRescanServer() {
    try {
      const scan = await startServerScan();
      setStatus({
        kind: "ok",
        msg: scan.scanning
          ? `Server scan started${scan.count ? ` (${scan.count} items)` : ""}`
          : "Server scan completed",
      });
    } catch (err) {
      setStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : "Scan failed",
      });
    }
  }

  async function handleDisconnect() {
    clearNavidromeConfig();
    await clearNavidromeIndex();
    setUsername("");
    setPassword("");
    setLastIndexedAt(0);
    setIndexText("");
    setStatus({ kind: "idle", msg: "" });
  }

  return (
    <form class="nd-settings-card" onSubmit={handleTestAndSave}>
      <div class="nd-field">
        <label for="ndUrl">{t("nd_server_url")}</label>
        <input
          id="ndUrl"
          type="url"
          placeholder="http://localhost:4533"
          value={url()}
          onInput={(e) => setUrl(e.currentTarget.value)}
          required
        />
        <Show when={isMixedContentLocalHttp(url())}>
          <div class="nd-status warn">
            <i class="ri-information-line"></i>
            <div>
              <p>
                Firefox &amp; Safari block HTTP local IPs from HTTPS sites.
                Serve Navidrome over HTTPS instead:
              </p>
              <ul>
                <li>
                  <strong>Online / remote:</strong>{" "}
                  <code>tailscale serve --bg 4533</code>
                </li>
                <li>
                  <strong>Offline / LAN (Caddy):</strong>{" "}
                  <code>
                    caddy reverse-proxy --from https://&lt;lan-ip&gt; --to
                    localhost:4533 --internal-certs
                  </code>{" "}
                  (accept the cert once or trust Caddy&apos;s root CA)
                </li>
                <li>
                  <strong>Same device:</strong>{" "}
                  <code>http://localhost:4533</code>
                </li>
              </ul>
            </div>
          </div>
        </Show>
      </div>

      <div class="nd-field">
        <label for="ndUser">{t("nd_username")}</label>
        <input
          id="ndUser"
          type="text"
          autocomplete="username"
          value={username()}
          onInput={(e) => setUsername(e.currentTarget.value)}
          required
        />
      </div>

      <div class="nd-field">
        <label for="ndPass">{t("nd_password")}</label>
        <div class="nd-password-wrap">
          <input
            id="ndPass"
            type={showPw() ? "text" : "password"}
            autocomplete="current-password"
            placeholder={isNavidromeConfigured() ? t("nd_password_saved") : ""}
            value={password()}
            onInput={(e) => setPassword(e.currentTarget.value)}
          />
          <button
            type="button"
            aria-label="Toggle password visibility"
            onClick={() => setShowPw(!showPw())}
          >
            <i class={showPw() ? "ri-eye-off-line" : "ri-eye-line"}></i>
          </button>
        </div>
      </div>

      <div class="nd-actions-row">
        <button type="submit" class="primary" disabled={testing()}>
          <i
            class={
              testing() ? "ri-loader-3-line loading-spinner" : "ri-check-line"
            }
          ></i>
          {testing() ? t("nd_testing") : t("nd_test_save")}
        </button>

        <Show when={isNavidromeConfigured()}>
          <button
            type="button"
            disabled={indexing()}
            onClick={handleRebuildIndex}
          >
            <i
              class={
                indexing()
                  ? "ri-loader-3-line loading-spinner"
                  : "ri-refresh-line"
              }
            ></i>
            {indexing() ? t("nd_syncing_index") : t("nd_rebuild_index")}
          </button>

          <button type="button" onClick={handleRescanServer}>
            <i class="ri-refresh-line"></i>
            {t("nd_rescan_server")}
          </button>

          <button type="button" onClick={handleDisconnect}>
            {t("nd_disconnect")}
          </button>
        </Show>
      </div>

      <Show when={status().msg}>
        <div class={["nd-status", status().kind]}>
          <i
            class={
              status().kind === "ok" ? "ri-check-line" : "ri-error-warning-line"
            }
          ></i>
          <span>{status().msg}</span>
        </div>
      </Show>

      <div class="nd-field">
        <label for="ndFormat">{t("nd_stream_format")}</label>
        <select
          id="ndFormat"
          value={transcodeFormat()}
          onChange={(e) => {
            const val = e.currentTarget.value as NavidromeTranscodeFormat;
            setTranscodeFormat(val);
            persistPrefs({ transcodeFormat: val });
          }}
        >
          <option value="raw">{t("nd_format_raw")}</option>
          <option value="opus">Opus</option>
          <option value="mp3">MP3</option>
          <option value="aac">AAC</option>
        </select>
      </div>

      <Show when={transcodeFormat() !== "raw"}>
        <div class="nd-field">
          <label for="ndBitrate">{t("nd_max_bitrate")}</label>
          <select
            id="ndBitrate"
            value={String(maxBitRate())}
            onChange={(e) => {
              const val = Number(e.currentTarget.value);
              setMaxBitRate(val);
              persistPrefs({ maxBitRate: val });
            }}
          >
            <option value="0">{t("nd_bitrate_auto")}</option>
            <option value="64">64 kbps</option>
            <option value="96">96 kbps</option>
            <option value="128">128 kbps</option>
            <option value="192">192 kbps</option>
            <option value="256">256 kbps</option>
            <option value="320">320 kbps</option>
          </select>
        </div>
      </Show>

      <span
        class="nd-toggle-row"
        role="checkbox"
        aria-checked={scrobble() ? "true" : "false"}
        tabindex="0"
        onClick={() => {
          const next = !scrobble();
          setScrobble(next);
          persistPrefs({ scrobble: next });
        }}
      >
        <span>{t("nd_scrobble")}</span>
        <i class={scrobble() ? "ri-toggle-fill" : "ri-toggle-line"}></i>
      </span>

      <span
        class="nd-toggle-row"
        role="checkbox"
        aria-checked={showBadge() ? "true" : "false"}
        tabindex="0"
        onClick={() => {
          const next = !showBadge();
          setShowBadge(next);
          persistPrefs({ showFormatBadge: next });
        }}
      >
        <span>{t("nd_show_format_badge")}</span>
        <i class={showBadge() ? "ri-toggle-fill" : "ri-toggle-line"}></i>
      </span>

      <Show when={indexText() || lastIndexedAt() > 0}>
        <p class="nd-meta-line">
          {indexText() ||
            `Last synced: ${new Date(lastIndexedAt()).toLocaleString()}`}
        </p>
      </Show>
    </form>
  );
}
