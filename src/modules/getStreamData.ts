import { store, setStore } from "@stores";
import { normalizeInstanceUrl } from "@config";
import { shuffle } from "@utils";
import { streamCache } from "./audioCache";
import { getContributorToken, lookupCommunityStream } from "./community";
import { pushStreamStage } from "./playback";

const INSTANCES = [
  "https://invidious.f5.si",
  "https://yt.chocolatemoo53.com",
  "https://invi.susurrando.com",
  "https://eu.yt.chocolatemoo53.com",
  "https://invidious.darkness.services",
];

export default async function (
  id: string,
  signal?: AbortSignal,
  excludeProxies: string[] = [],
): Promise<Invidious | Record<"error" | "message", string>> {
  const fetchData = async (proxy: string): Promise<Invidious> => {
    const url = proxy ? `${proxy}/api/v1/videos/${id}` : `/s/${id}`;
    const token = !proxy ? getContributorToken() : "";
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        ...(token ? { "X-Community-Token": token } : {}),
      },
      signal,
    });
    if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
    const data = await res.json();

    // Harvest related edges from ANY Invidious response (even if adaptiveFormats
    // validation or later playback fails). Skip /s/:id (proxy === "") because it
    // echoes edges back from D1.
    if (
      proxy &&
      store.config.discover &&
      Array.isArray(data?.recommendedVideos) &&
      data.recommendedVideos.length > 0
    ) {
      void import("./discover").then((m) => {
        void m.submitRelatedEdges(id, { ...data, proxy });
      });
    }

    if (
      !data ||
      !("adaptiveFormats" in data) ||
      !Array.isArray(data.adaptiveFormats)
    ) {
      throw new Error(
        data?.error ||
          "Invalid response: adaptiveFormats missing or not an array",
      );
    }

    if (
      !data.adaptiveFormats.every(
        (f: { type: string }) => typeof f.type === "string",
      )
    ) {
      throw new Error("Invalid response: formats missing type property");
    }

    if (
      !data.adaptiveFormats.some((f: { type: string }) =>
        f.type.startsWith("audio"),
      )
    ) {
      throw new Error("Invalid response: no audio streams found");
    }

    return data;
  };

  async function getData() {
    const custom = normalizeInstanceUrl(store.config.invidiousInstance);
    if (custom) {
      try {
        const data = await fetchData(custom);
        data.proxy = custom;
        return data;
      } catch (e) {
        console.error(`Custom Invidious instance ${custom} failed:`, e);
        return undefined;
      }
    }

    // 0. Try shared community extraction cache (direct lookup on cold start too)
    pushStreamStage(id, "CM");
    const shared = await lookupCommunityStream(id, signal, excludeProxies);
    if (shared) {
      return shared;
    }

    // 1. Try current proxy first if available and not excluded
    let ivAttempt = 0;
    const labelIv = (proxy: string) => {
      const idx = INSTANCES.indexOf(proxy);
      return idx >= 0 ? `IV${idx + 1}` : `IV${++ivAttempt}`;
    };

    const currentProxy = store.player.proxy;
    if (currentProxy && !excludeProxies.includes(currentProxy)) {
      pushStreamStage(id, labelIv(currentProxy));
      try {
        const data = await fetchData(currentProxy);
        data.proxy = currentProxy;
        return data;
      } catch (e) {
        console.warn(
          `Prefetch failed with error ${(e as Error).message} on ${currentProxy}, starting retries...`,
        );
      }
    }

    // 2. One by one retry through all non-excluded instances (fresh shuffle per call)
    for (const proxy of shuffle([...INSTANCES])) {
      if (proxy === currentProxy || excludeProxies.includes(proxy)) continue;
      pushStreamStage(id, labelIv(proxy));
      try {
        const data = await fetchData(proxy);
        data.proxy = proxy;
        return data;
      } catch {
        console.warn(`Proxy ${proxy} failed, trying next...`);
      }
    }

    // 3. Last resort: Emergency Fallback (Local Edge Function)
    pushStreamStage(id, "YF");
    try {
      console.warn("All proxies failed, attempting emergency fallback...");
      const data = await fetchData("");
      data.proxy = "";
      // reset proxy to use local fallback
      return data;
    } catch (e) {
      console.error("Emergency fallback failed:", e);
    }
  }
  const cached = streamCache.get(id) as Invidious;

  const data = cached || (await getData());

  if (data) {
    streamCache.set(id, data);
    setStore((s) => {
      s.player.proxy = data.proxy || "";
    });
    return data;
  }

  const custom = normalizeInstanceUrl(store.config.invidiousInstance);
  return {
    error: custom ? "Custom instance failed" : "All proxies failed",
    message: custom
      ? `Failed to fetch stream data from custom instance ${custom}`
      : "Failed to fetch stream data from all available instances",
  };
}
