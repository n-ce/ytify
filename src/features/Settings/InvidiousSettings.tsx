import { createSignal, Show } from "solid-js";
import { setConfig, setStore, store } from "@stores";
import { normalizeInstanceUrl } from "@config";
import { isMixedContentLocalHttp } from "@modules/navidrome/config";

export default function InvidiousSettings() {
  const [url, setUrl] = createSignal(store.config.invidiousInstance || "");
  const [testing, setTesting] = createSignal(false);
  const [status, setStatus] = createSignal<{
    kind: "ok" | "err" | "idle";
    msg: string;
  }>(
    store.config.invidiousInstance
      ? { kind: "ok", msg: `Enforced • ${store.config.invidiousInstance}` }
      : { kind: "idle", msg: "" },
  );

  async function probeInstance(baseUrl: string): Promise<string> {
    try {
      const statsRes = await fetch(`${baseUrl}/api/v1/stats`, {
        headers: { Accept: "application/json" },
      });
      if (statsRes.ok) {
        const stats = (await statsRes.json()) as {
          software?: { name?: string; version?: string };
        };
        if (stats?.software?.name) {
          return `${stats.software.name}${stats.software.version ? ` ${stats.software.version}` : ""}`;
        }
      }
    } catch {
      // Fall through to search check if /stats is disabled or blocked.
    }

    const searchRes = await fetch(
      `${baseUrl}/api/v1/search?q=test&type=video`,
      { headers: { Accept: "application/json" } },
    );
    if (!searchRes.ok) {
      throw new Error(`HTTP ${searchRes.status}`);
    }
    const items = await searchRes.json();
    if (!Array.isArray(items)) {
      throw new Error("Invalid Invidious API response");
    }
    return "Invidious API";
  }

  async function handleTestAndSave(e: Event) {
    e.preventDefault();
    const cleanUrl = normalizeInstanceUrl(url());
    if (!cleanUrl) {
      setConfig("invidiousInstance", "");
      setStore((s) => {
        s.player.proxy = "";
      });
      setStatus({ kind: "idle", msg: "" });
      return;
    }

    setTesting(true);
    setStatus({ kind: "idle", msg: "" });
    try {
      const label = await probeInstance(cleanUrl);
      setConfig("invidiousInstance", cleanUrl);
      setStore((s) => {
        s.player.proxy = cleanUrl;
        s.snackbar = `Invidious enforced • ${cleanUrl}`;
      });
      setUrl(cleanUrl);
      setStatus({ kind: "ok", msg: `Connected • ${label}` });
    } catch (err) {
      const fallback = isMixedContentLocalHttp(cleanUrl)
        ? `Blocked by browser: HTTPS pages can't reach non-localhost HTTP addresses like ${cleanUrl}. Serve it over HTTPS (e.g. "tailscale serve --bg 3000" or Caddy).`
        : err instanceof Error
          ? err.message
          : "Connection failed";
      setStatus({ kind: "err", msg: fallback });
    } finally {
      setTesting(false);
    }
  }

  function handleClear() {
    setConfig("invidiousInstance", "");
    setStore((s) => {
      s.player.proxy = "";
      s.snackbar = "Using built-in Invidious instances";
    });
    setUrl("");
    setStatus({ kind: "idle", msg: "" });
  }

  return (
    <form class="nd-settings-card" onSubmit={handleTestAndSave}>
      <div class="nd-field">
        <label for="ivUrl">Instance URL</label>
        <input
          id="ivUrl"
          type="url"
          placeholder="https://invidious.example.com"
          value={url()}
          onInput={(e) => setUrl(e.currentTarget.value)}
        />
        <Show when={isMixedContentLocalHttp(url())}>
          <div class="nd-status warn">
            <i class="ri-information-line"></i>
            <div>
              <p>
                Firefox &amp; Safari block HTTP local IPs from HTTPS sites.
                Serve your instance over HTTPS instead:
              </p>
              <ul>
                <li>
                  <strong>Online / remote:</strong>{" "}
                  <code>tailscale serve --bg 3000</code>
                </li>
                <li>
                  <strong>Offline / LAN (Caddy):</strong>{" "}
                  <code>
                    caddy reverse-proxy --from https://&lt;lan-ip&gt; --to
                    localhost:3000 --internal-certs
                  </code>
                </li>
              </ul>
            </div>
          </div>
        </Show>
      </div>

      <div class="nd-actions-row">
        <button type="submit" class="primary" disabled={testing()}>
          <i
            class={
              testing() ? "ri-loader-3-line loading-spinner" : "ri-check-line"
            }
          ></i>
          {testing() ? "Connecting..." : "Test & Save"}
        </button>

        <Show when={store.config.invidiousInstance}>
          <button type="button" onClick={handleClear}>
            Clear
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

      <div class="nd-status">
        <i class="ri-information-line"></i>
        <span>
          Using a custom instance keeps it private: Community submissions,
          playback cache lookups, and hosted fallback are skipped while set.
          You can still browse the Community tab.
        </span>
      </div>
    </form>
  );
}
