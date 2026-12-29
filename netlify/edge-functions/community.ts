import type { Config, Context } from "@netlify/edge-functions";
import { getStore } from "@netlify/blobs";

const STORE_NAME = "community-listening";
const STREAMS_KEY = "streams-v1";
const CREDITS_KEY = "credits-v1";
const MAX_TTL_SEC = 6 * 60 * 60;

interface CompressedFormat {
  type: string;
  bitrate: string;
  mimeType?: string;
  itag?: string;
  d: Record<string, string>;
}

interface CompressedStreamStub {
  base: string;
  common: Record<string, string>;
  formats: CompressedFormat[];
}

interface StoredStreamEntry {
  id: string;
  title: string;
  author: string;
  authorId: string;
  lengthSeconds: number;
  proxy: string;
  expiresAt: number;
  stub: CompressedStreamStub;
  contributor?: string;
  submittedAt: number;
}

type StreamsMap = Record<string, StoredStreamEntry>;
type CreditsMap = Record<string, number>;

const jsonHeaders = {
  "content-type": "application/json",
  "Cache-Control": "no-store",
};

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function signVoucher(
  contributorId: string,
  credits: number,
  secret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = `${contributorId}:${credits}`;
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  const sigHex = Array.from(new Uint8Array(sig), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `${payload}.${sigHex}`;
}

function isValidHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function pruneExpired(streams: StreamsMap, nowSec: number): StreamsMap {
  const active: StreamsMap = {};
  for (const [id, entry] of Object.entries(streams)) {
    if (entry && entry.expiresAt > nowSec && entry.stub?.base) {
      active[id] = entry;
    }
  }
  return active;
}

function validateSubmission(
  raw: unknown,
  nowSec: number,
): StoredStreamEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;

  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!id || id.length > 32 || id.startsWith("nd:")) return null;

  const proxy = typeof body.proxy === "string" ? body.proxy.trim() : "";
  if (!isValidHttpsUrl(proxy)) return null;

  const stub = body.stub as CompressedStreamStub | undefined;
  if (
    !stub ||
    typeof stub.base !== "string" ||
    !isValidHttpsUrl(stub.base) ||
    typeof stub.common !== "object" ||
    !stub.common ||
    !Array.isArray(stub.formats) ||
    stub.formats.length === 0
  ) {
    return null;
  }

  const rawExpire = Number(body.expiresAt);
  if (!Number.isFinite(rawExpire) || rawExpire <= nowSec) return null;
  const expiresAt = Math.min(Math.floor(rawExpire), nowSec + MAX_TTL_SEC);

  const validFormats = stub.formats.filter(
    (f) =>
      f &&
      typeof f.type === "string" &&
      f.type.startsWith("audio") &&
      typeof f.d === "object" &&
      f.d !== null,
  );
  if (!validFormats.length) return null;

  return {
    id,
    title: typeof body.title === "string" ? body.title.slice(0, 200) : "",
    author: typeof body.author === "string" ? body.author.slice(0, 120) : "",
    authorId:
      typeof body.authorId === "string" ? body.authorId.slice(0, 64) : "",
    lengthSeconds: Number.isFinite(Number(body.lengthSeconds))
      ? Math.max(0, Math.floor(Number(body.lengthSeconds)))
      : 0,
    proxy,
    expiresAt,
    stub: {
      base: stub.base,
      common: stub.common,
      formats: validFormats,
    },
    submittedAt: nowSec,
  };
}

export default async (request: Request, _context: Context) => {
  const url = new URL(request.url);
  const nowSec = Math.floor(Date.now() / 1000);
  const secret =
    (typeof Netlify !== "undefined"
      ? Netlify.env.get("COMMUNITY_HMAC_SECRET")
      : undefined) || "";

  let blobStore: ReturnType<typeof getStore>;
  try {
    blobStore = getStore({ name: STORE_NAME, consistency: "eventual" });
  } catch {
    return new Response(JSON.stringify({ items: [] }), {
      status: 503,
      headers: jsonHeaders,
    });
  }

  const token = request.headers.get("x-community-token")?.trim() || "";
  const contributorId = token ? (await sha256Hex(token)).slice(0, 24) : "";

  if (request.method === "GET") {
    const rawStreams =
      ((await blobStore.get(STREAMS_KEY, {
        type: "json",
      })) as StreamsMap | null) || {};
    const streams = pruneExpired(rawStreams, nowSec);

    const lookupId = url.searchParams.get("id");
    if (lookupId) {
      const entry = streams[lookupId];
      if (!entry) {
        return new Response(JSON.stringify(null), {
          status: 404,
          headers: jsonHeaders,
        });
      }
      const { contributor: _contributor, ...publicEntry } = entry;
      return new Response(JSON.stringify(publicEntry), {
        headers: {
          "content-type": "application/json",
          "Cache-Control": "public, max-age=60",
        },
      });
    }

    const items = Object.values(streams)
      .sort((a, b) => b.submittedAt - a.submittedAt)
      .map((entry) => ({
        id: entry.id,
        title: entry.title,
        author: entry.author,
        authorId: entry.authorId,
        lengthSeconds: entry.lengthSeconds,
        expiresAt: entry.expiresAt,
      }));

    let credits: number | undefined;
    let voucher: string | undefined;
    if (contributorId) {
      const creditsMap =
        ((await blobStore.get(CREDITS_KEY, {
          type: "json",
        })) as CreditsMap | null) || {};
      credits = creditsMap[contributorId] || 0;
      if (secret) {
        voucher = await signVoucher(contributorId, credits, secret);
      }
    }

    return new Response(JSON.stringify({ items, credits, voucher }), {
      headers: {
        "content-type": "application/json",
        "Cache-Control": contributorId ? "no-store" : "public, max-age=30",
      },
    });
  }

  if (request.method === "POST") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON" }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const entry = validateSubmission(body, nowSec);
    if (!entry) {
      return new Response(JSON.stringify({ error: "Invalid payload" }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const rawStreams =
      ((await blobStore.get(STREAMS_KEY, {
        type: "json",
      })) as StreamsMap | null) || {};
    const streams = pruneExpired(rawStreams, nowSec);

    const isNewOrRefreshed = !streams[entry.id];
    if (contributorId) entry.contributor = contributorId;
    streams[entry.id] = entry;

    await blobStore.setJSON(STREAMS_KEY, streams);

    let credits: number | undefined;
    let voucher: string | undefined;

    if (contributorId && isNewOrRefreshed) {
      const creditsMap =
        ((await blobStore.get(CREDITS_KEY, {
          type: "json",
        })) as CreditsMap | null) || {};
      const nextCredits = (creditsMap[contributorId] || 0) + 1;
      creditsMap[contributorId] = nextCredits;
      await blobStore.setJSON(CREDITS_KEY, creditsMap);
      credits = nextCredits;
      if (secret) {
        voucher = await signVoucher(contributorId, nextCredits, secret);
      }
    }

    return new Response(
      JSON.stringify({ ok: true, id: entry.id, credits, voucher }),
      {
        status: 200,
        headers: jsonHeaders,
      },
    );
  }

  return new Response(JSON.stringify({ error: "Method not allowed" }), {
    status: 405,
    headers: jsonHeaders,
  });
};

export const config: Config = {
  path: "/api/community",
};
