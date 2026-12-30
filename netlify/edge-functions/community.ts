import type { Config, Context } from "@netlify/edge-functions";
import { getStore } from "@netlify/blobs";

const STORE_NAME = "community-listening";
const LEGACY_V1_KEY = "streams-v1";
const LEGACY_V2_KEY = "streams-v2";
const STREAMS_KEY = "streams-v3";
const RECOVERY_KEY = "streams-v3-reconciled";
const CREDITS_KEY = "credits-v1";
const STREAM_PREFIX = "s:";
const MAX_TTL_SEC = 6 * 60 * 60;
const RECONCILE_BATCH_SIZE = 20;
const RECONCILE_MAX_PER_CALL = 100;

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const TOKEN_HEX_RE = /^[0-9a-f]{48}$/;

const ALLOWED_PROXY_HOSTS = new Set([
  "invidious.f5.si",
  "yt.chocolatemoo53.com",
  "invi.susurrando.com",
  "eu.yt.chocolatemoo53.com",
  "invidious.darkness.services",
]);

interface CompressedFormat {
  type: string;
  bitrate: string;
  encoding?: string;
  clen?: string;
  resolution?: string;
  quality?: string;
  d: string | Record<string, string>;
}

interface CompressedStreamStub {
  base: string;
  common: string | Record<string, string>;
  formats: CompressedFormat[];
}

interface StreamMetaV3 {
  id: string;
  title: string;
  author: string;
  authorId: string;
  lengthSeconds: number;
  expiresAt: number;
  submittedAt: number;
  contributor?: string;
  genre?: string;
  viewCount?: number;
  likeCount?: number;
  published?: number;
  authorVerified?: boolean;
  aiMade?: boolean;
}

interface StoredStreamEntry extends StreamMetaV3 {
  proxy: string;
  stub: CompressedStreamStub;
}

type StreamsMap = Record<string, StreamMetaV3>;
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

function parseHttpsUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && Boolean(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

function sanitizeOptionalNumber(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.floor(n);
}

function pruneExpiredStreams(
  streams: StreamsMap,
  nowSec: number,
): { active: StreamsMap; expiredIds: string[] } {
  const active: StreamsMap = {};
  const expiredIds: string[] = [];
  for (const [id, entry] of Object.entries(streams)) {
    if (entry && YOUTUBE_ID_RE.test(id) && entry.expiresAt > nowSec) {
      active[id] = entry;
    } else {
      expiredIds.push(id);
    }
  }
  return { active, expiredIds };
}

function toStreamMeta(entry: StoredStreamEntry): StreamMetaV3 {
  const meta: StreamMetaV3 = {
    id: entry.id,
    title: entry.title,
    author: entry.author,
    authorId: entry.authorId,
    lengthSeconds: entry.lengthSeconds,
    expiresAt: entry.expiresAt,
    submittedAt: entry.submittedAt,
  };
  if (entry.contributor) meta.contributor = entry.contributor;
  if (entry.genre) meta.genre = entry.genre;
  if (typeof entry.viewCount === "number") meta.viewCount = entry.viewCount;
  if (typeof entry.likeCount === "number") meta.likeCount = entry.likeCount;
  if (typeof entry.published === "number") meta.published = entry.published;
  if (typeof entry.authorVerified === "boolean") {
    meta.authorVerified = entry.authorVerified;
  }
  if (typeof entry.aiMade === "boolean") meta.aiMade = entry.aiMade;
  return meta;
}

function toPublicListItem(entry: StreamMetaV3) {
  const item: Omit<StreamMetaV3, "contributor" | "submittedAt"> = {
    id: entry.id,
    title: entry.title,
    author: entry.author,
    authorId: entry.authorId,
    lengthSeconds: entry.lengthSeconds,
    expiresAt: entry.expiresAt,
  };
  if (entry.genre) item.genre = entry.genre;
  if (typeof entry.viewCount === "number") item.viewCount = entry.viewCount;
  if (typeof entry.likeCount === "number") item.likeCount = entry.likeCount;
  if (typeof entry.published === "number") item.published = entry.published;
  if (typeof entry.authorVerified === "boolean") {
    item.authorVerified = entry.authorVerified;
  }
  if (typeof entry.aiMade === "boolean") item.aiMade = entry.aiMade;
  return item;
}

async function deleteExpiredStreamBlobs(
  blobStore: ReturnType<typeof getStore>,
  expiredIds: string[],
): Promise<void> {
  if (!expiredIds.length) return;
  await Promise.allSettled(
    expiredIds.map((id) => blobStore.delete(`${STREAM_PREFIX}${id}`)),
  );
}

/**
 * One-time recovery for `s:<id>` blobs orphaned when the v2->v3 migration
 * raced under eventual consistency. Re-indexes unexpired valid blobs into
 * `streams-v3`, deletes expired/invalid orphans, and writes a completion marker
 * once no orphans remain.
 */
async function reconcileOrphanedStreams(
  blobStore: ReturnType<typeof getStore>,
  streams: StreamsMap,
  nowSec: number,
): Promise<{
  streams: StreamsMap;
  recovered: number;
  expiredIds: string[];
  complete: boolean;
}> {
  const { blobs } = await blobStore.list({ prefix: STREAM_PREFIX });
  const orphanedKeys = blobs
    .map((b) => b.key)
    .filter((key) => {
      const id = key.slice(STREAM_PREFIX.length);
      return !(id in streams);
    });

  if (orphanedKeys.length === 0) {
    return { streams, recovered: 0, expiredIds: [], complete: true };
  }

  const batchKeys = orphanedKeys.slice(0, RECONCILE_MAX_PER_CALL);
  const complete = orphanedKeys.length === batchKeys.length;
  const expiredIds: string[] = [];
  let recovered = 0;

  for (let i = 0; i < batchKeys.length; i += RECONCILE_BATCH_SIZE) {
    const chunk = batchKeys.slice(i, i + RECONCILE_BATCH_SIZE);
    await Promise.allSettled(
      chunk.map(async (key) => {
        const id = key.slice(STREAM_PREFIX.length);
        if (!YOUTUBE_ID_RE.test(id)) {
          expiredIds.push(id);
          return;
        }
        const entry = (await blobStore.get(key, {
          type: "json",
        })) as StoredStreamEntry | null;
        if (!entry || entry.expiresAt <= nowSec || !entry.stub?.base) {
          expiredIds.push(id);
          return;
        }
        streams[id] = toStreamMeta({ ...entry, id });
        recovered++;
      }),
    );
  }

  return { streams, recovered, expiredIds, complete };
}

/**
 * One-time migration from `streams-v2` (or legacy `streams-v1`) to `streams-v3`.
 */
async function loadStreamsOrMigrate(
  blobStore: ReturnType<typeof getStore>,
  nowSec: number,
): Promise<StreamsMap> {
  const existing = (await blobStore.get(STREAMS_KEY, {
    type: "json",
  })) as StreamsMap | null;
  if (existing !== null) return existing;

  const v2 = (await blobStore.get(LEGACY_V2_KEY, {
    type: "json",
  })) as StreamsMap | null;
  if (v2 !== null) {
    const migrated: StreamsMap = {};
    for (const [id, entry] of Object.entries(v2)) {
      const normalizedId = entry?.id || id;
      if (
        !entry ||
        !YOUTUBE_ID_RE.test(normalizedId) ||
        entry.expiresAt <= nowSec
      ) {
        continue;
      }
      migrated[normalizedId] = { ...entry, id: normalizedId };
    }
    await blobStore.setJSON(STREAMS_KEY, migrated);
    await blobStore.delete(LEGACY_V2_KEY);
    return migrated;
  }

  const v1 = (await blobStore.get(LEGACY_V1_KEY, {
    type: "json",
  })) as Record<string, StoredStreamEntry> | null;
  if (!v1) return {};

  const migrated: StreamsMap = {};
  const writeOps: Promise<unknown>[] = [];

  for (const [id, entry] of Object.entries(v1)) {
    const normalizedId = entry?.id || id;
    if (
      !entry ||
      !YOUTUBE_ID_RE.test(normalizedId) ||
      entry.expiresAt <= nowSec ||
      !entry.stub?.base
    ) {
      continue;
    }
    const normalized: StoredStreamEntry = { ...entry, id: normalizedId };
    migrated[normalizedId] = toStreamMeta(normalized);
    writeOps.push(
      blobStore.setJSON(`${STREAM_PREFIX}${normalizedId}`, normalized),
    );
  }

  await Promise.all(writeOps);
  await blobStore.setJSON(STREAMS_KEY, migrated);
  await blobStore.delete(LEGACY_V1_KEY);

  return migrated;
}

export function validateSubmission(
  raw: unknown,
  nowSec: number,
): StoredStreamEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;

  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!YOUTUBE_ID_RE.test(id)) return null;

  const proxy = typeof body.proxy === "string" ? body.proxy.trim() : "";
  const proxyUrl = parseHttpsUrl(proxy);
  if (!proxyUrl || !ALLOWED_PROXY_HOSTS.has(proxyUrl.hostname)) return null;

  const isValidParams = (v: unknown) =>
    typeof v === "string" || (typeof v === "object" && v !== null);

  const stub = body.stub as CompressedStreamStub | undefined;
  if (
    !stub ||
    typeof stub.base !== "string" ||
    !isValidParams(stub.common) ||
    !Array.isArray(stub.formats) ||
    stub.formats.length === 0
  ) {
    return null;
  }

  const baseUrl = parseHttpsUrl(stub.base);
  if (
    !baseUrl ||
    (!baseUrl.hostname.endsWith(".googlevideo.com") &&
      baseUrl.hostname !== proxyUrl.hostname)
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
      (f.type.startsWith("audio") || f.type.startsWith("video")) &&
      isValidParams(f.d),
  );
  if (!validFormats.some((f) => f.type.startsWith("audio"))) return null;

  const genre =
    typeof body.genre === "string" ? body.genre.trim().slice(0, 40) : "";
  const viewCount = sanitizeOptionalNumber(body.viewCount);
  const likeCount = sanitizeOptionalNumber(body.likeCount);
  const published = sanitizeOptionalNumber(body.published);

  const entry: StoredStreamEntry = {
    id,
    title: typeof body.title === "string" ? body.title.slice(0, 200) : "",
    author: typeof body.author === "string" ? body.author.slice(0, 120) : "",
    authorId:
      typeof body.authorId === "string" ? body.authorId.slice(0, 64) : "",
    lengthSeconds: Number.isFinite(Number(body.lengthSeconds))
      ? Math.max(0, Math.floor(Number(body.lengthSeconds)))
      : 0,
    proxy: proxyUrl.origin,
    expiresAt,
    stub: {
      base: stub.base,
      common: stub.common,
      formats: validFormats,
    },
    submittedAt: nowSec,
  };

  if (genre) entry.genre = genre;
  if (typeof viewCount === "number") entry.viewCount = viewCount;
  if (typeof likeCount === "number") entry.likeCount = likeCount;
  if (typeof published === "number") entry.published = published;
  if (typeof body.authorVerified === "boolean") {
    entry.authorVerified = body.authorVerified;
  }
  if (typeof body.aiMade === "boolean") entry.aiMade = body.aiMade;

  return entry;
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
    blobStore = getStore({ name: STORE_NAME, consistency: "strong" });
  } catch {
    return new Response(JSON.stringify({ items: [] }), {
      status: 503,
      headers: jsonHeaders,
    });
  }

  const rawToken = request.headers.get("x-community-token")?.trim() || "";
  const validToken = TOKEN_HEX_RE.test(rawToken) ? rawToken : "";
  const contributorId = validToken
    ? (await sha256Hex(validToken)).slice(0, 24)
    : "";

  if (request.method === "GET") {
    const lookupId = url.searchParams.get("id")?.trim();
    if (
      lookupId !== null &&
      lookupId !== undefined &&
      url.searchParams.has("id")
    ) {
      if (!YOUTUBE_ID_RE.test(lookupId)) {
        return new Response(JSON.stringify(null), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      let entry = (await blobStore.get(`${STREAM_PREFIX}${lookupId}`, {
        type: "json",
      })) as StoredStreamEntry | null;
      if (!entry) {
        const migrated = await loadStreamsOrMigrate(blobStore, nowSec);
        if (migrated[lookupId]) {
          entry = (await blobStore.get(`${STREAM_PREFIX}${lookupId}`, {
            type: "json",
          })) as StoredStreamEntry | null;
        }
      }
      if (!entry || entry.expiresAt <= nowSec || !entry.stub?.base) {
        return new Response(JSON.stringify(null), {
          status: 404,
          headers: jsonHeaders,
        });
      }

      const remainingSec = Math.max(1, entry.expiresAt - nowSec);
      const sMaxAge = Math.min(remainingSec, 15 * 60);
      const { contributor: _contributor, ...publicEntry } = entry;
      return new Response(JSON.stringify(publicEntry), {
        headers: {
          "content-type": "application/json",
          "Cache-Control": `public, max-age=${remainingSec}, s-maxage=${sMaxAge}`,
        },
      });
    }

    const [rawStreams, recoveryMarker] = await Promise.all([
      loadStreamsOrMigrate(blobStore, nowSec),
      blobStore.get(RECOVERY_KEY, { type: "json" }).catch(() => null),
    ]);
    let { active: streams, expiredIds } = pruneExpiredStreams(
      rawStreams,
      nowSec,
    );
    let recovered = 0;
    let markReconciled = false;

    if (recoveryMarker === null) {
      try {
        const res = await reconcileOrphanedStreams(blobStore, streams, nowSec);
        streams = res.streams;
        recovered = res.recovered;
        markReconciled = res.complete;
        if (res.expiredIds.length > 0) {
          expiredIds = [...expiredIds, ...res.expiredIds];
        }
      } catch (err) {
        console.warn("[community] orphan reconcile failed:", err);
      }
    }

    if (expiredIds.length > 0 || recovered > 0) {
      const writes = await Promise.allSettled([
        blobStore.setJSON(STREAMS_KEY, streams),
        deleteExpiredStreamBlobs(blobStore, expiredIds),
      ]);
      if (markReconciled && writes[0].status === "fulfilled") {
        await blobStore.setJSON(RECOVERY_KEY, {
          at: nowSec,
          recovered,
          deleted: expiredIds.length,
        });
      }
    } else if (markReconciled) {
      await blobStore.setJSON(RECOVERY_KEY, {
        at: nowSec,
        recovered: 0,
        deleted: 0,
      });
    }

    const items = Object.values(streams)
      .sort((a, b) => b.submittedAt - a.submittedAt)
      .map(toPublicListItem);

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

    const rawStreams = await loadStreamsOrMigrate(blobStore, nowSec);
    const { active: streams, expiredIds } = pruneExpiredStreams(
      rawStreams,
      nowSec,
    );

    // Refuse to overwrite an already-active s:<id> entry.
    if (streams[entry.id] && streams[entry.id].expiresAt > nowSec) {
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
      return new Response(
        JSON.stringify({
          ok: true,
          id: entry.id,
          duplicate: true,
          credits,
          voucher,
        }),
        { status: 200, headers: jsonHeaders },
      );
    }

    if (contributorId) entry.contributor = contributorId;
    streams[entry.id] = toStreamMeta(entry);

    await Promise.all([
      blobStore.setJSON(`${STREAM_PREFIX}${entry.id}`, entry),
      blobStore.setJSON(STREAMS_KEY, streams),
      deleteExpiredStreamBlobs(blobStore, expiredIds),
    ]);

    let credits: number | undefined;
    let voucher: string | undefined;

    if (contributorId) {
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
