import { playerStore, setPlayerStore } from "@stores";
import { shuffle } from "@utils";
import { streamCache } from "./audioCache";

const instances = shuffle([
  "https://invidious.schenkel.eti.br",
  "https://invidious.kemonomimi.nl",
  "https://echostreamz.com",
  "https://yt.chocolatemoo53.com",
  "https://eu.yt.chocolatemoo53.com"
]);

const STREAM_AUTH_SALT = "ytify-client-salt-2026";

async function getClientSignature(
  id: string,
): Promise<{ sig: string; t: string }> {
  try {
    const t = Math.floor(Date.now() / 30000).toString();
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(STREAM_AUTH_SALT),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuffer = await crypto.subtle.sign(
      "HMAC",
      key,
      enc.encode(`${id}:${t}`),
    );
    const sig = Array.from(new Uint8Array(sigBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return { sig, t };
  } catch {
    return { sig: "", t: "" };
  }
}

export default async function (
  id: string,
  signal?: AbortSignal,
): Promise<Invidious | Record<"error" | "message", string>> {
  const fetchData = async (proxy: string): Promise<Invidious> => {
    const headers: Record<string, string> = { Accept: "application/json" };

    // When invoking the local edge function fallback, include proof of authentic ytify client
    if (!proxy) {
      const { sig, t } = await getClientSignature(id);
      if (sig) {
        headers["x-ytify-sig"] = sig;
        headers["x-ytify-time"] = t;
      }
    }

    const url = proxy
      ? `${proxy}/api/v1/videos/${id}`
      : `/${id[0]}/${id.slice(1)}`;
    const res = await fetch(url, {
      headers,
      signal,
    });
    if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
    const data = await res.json();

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
    // 1. Try current proxy first if available
    if (playerStore.proxy) {
      const p = playerStore.proxy || instances[0];
      try {
        const data = await fetchData(p);
        data.proxy = p;
        return data;
      } catch (e) {
        console.warn(
          `Prefetch failed with error ${(e as Error).message} on ${p}, starting retries...`,
        );
      }
    }

    // 2. One by one retry through all instances
    for (const proxy of instances) {
      if (proxy === playerStore.proxy) continue;
      try {
        const data = await fetchData(proxy);
        data.proxy = proxy;
        return data;
      } catch (e) {
        console.warn(`Proxy ${proxy} failed, trying next...`);
      }
    }

    // 3. Last resort: Emergency Fallback (Local Edge Function)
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
    setPlayerStore("proxy", data.proxy || "");
    return data;
  }

  return {
    error: "All proxies failed",
    message: "Failed to fetch stream data from all available instances",
  };
}
