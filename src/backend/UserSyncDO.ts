import type { DurableObjectState } from "@cloudflare/workers-types";

export interface SyncTrack {
  id: string;
  title: string;
  duration: string;
  author: string;
  authorId: string;
  modified?: number;
  img?: string;
  albumId?: string;
  albumTitle?: string;
}

export interface SyncListItem {
  id: string;
  name: string;
  img: string;
  author?: string;
  year?: string;
  type?: string;
}

export type ListKey = "channels" | "playlists" | "albums";

export type CollectionOp =
  | { kind: "patch"; upsert?: string[]; remove?: string[]; prepend?: boolean }
  | { kind: "replace"; ids: string[] }
  | { kind: "delete" };

export interface ListOp {
  upsert?: SyncListItem[];
  removeIds?: string[];
  replace?: SyncListItem[];
}

export interface SyncOps {
  collections?: Record<string, CollectionOp>;
  lists?: Partial<Record<ListKey, ListOp>>;
  tracks?: Record<string, SyncTrack>;
}

export interface SyncRequest {
  sinceRev: number;
  ops?: SyncOps;
}

export interface SyncResponse {
  rev: number;
  changed: boolean;
  empty?: boolean;
  reset?: boolean;
  collections?: Record<string, string[]>;
  lists?: Partial<Record<ListKey, SyncListItem[]>>;
  tracks?: Record<string, SyncTrack>;
  deletedCollections?: string[];
}

interface SyncMeta {
  schema: 2;
  rev: number;
  prunedAt: number;
}

interface TombstoneEntry {
  rev: number;
  deletedAt: number;
}

type TombstoneMap = Record<string, TombstoneEntry>;
type TrackBucket = Record<string, SyncTrack>;

const JSON_HEADER = { "Content-Type": "application/json" };
const LIST_KEYS: readonly ListKey[] = ["channels", "playlists", "albums"];
const PREPEND_COLLECTIONS = new Set(["history", "favorites", "liked"]);
const MAX_HISTORY_SIZE = 1000;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TRACK_GC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const TRACK_GC_MIN_EXCESS = 100;

/** Deterministic FNV-1a hash mapping a track ID into one of 16 buckets (`0`–`f`). */
export function trackBucket(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) & 0xf).toString(16);
}

const parseJson = <T>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

function sanitizeTrack(
  id: string,
  raw: Record<string, unknown>,
): SyncTrack | null {
  if (!id || typeof raw?.title !== "string" || !raw.title) return null;
  const track: SyncTrack = {
    id,
    title: raw.title,
    duration: typeof raw.duration === "string" ? raw.duration : "",
    author: typeof raw.author === "string" ? raw.author : "",
    authorId: typeof raw.authorId === "string" ? raw.authorId : "",
  };
  if (typeof raw.modified === "number" && Number.isFinite(raw.modified)) {
    track.modified = raw.modified;
  }
  if (typeof raw.img === "string" && raw.img) track.img = raw.img;
  if (typeof raw.albumId === "string" && raw.albumId) {
    track.albumId = raw.albumId;
  }
  if (typeof raw.albumTitle === "string" && raw.albumTitle) {
    track.albumTitle = raw.albumTitle;
  }
  return track;
}

function tracksEqual(a: SyncTrack | undefined, b: SyncTrack): boolean {
  if (!a) return false;
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.duration === b.duration &&
    a.author === b.author &&
    a.authorId === b.authorId &&
    a.modified === b.modified &&
    a.img === b.img &&
    a.albumId === b.albumId &&
    a.albumTitle === b.albumTitle
  );
}

function dedupeStrings(ids: unknown[], limit?: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (limit && out.length >= limit) break;
  }
  return out;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function applyCollectionOp(
  current: string[] | null,
  op: CollectionOp,
  name: string,
): { next: string[]; changed: boolean } | { deleted: true; changed: boolean } {
  const limit = name === "history" ? MAX_HISTORY_SIZE : undefined;

  if (op.kind === "delete") {
    return { deleted: true, changed: current !== null };
  }

  if (op.kind === "replace") {
    const next = dedupeStrings(Array.isArray(op.ids) ? op.ids : [], limit);
    return { next, changed: current === null || !arraysEqual(current, next) };
  }

  const base = current ? [...current] : [];
  const removeSet = new Set(
    Array.isArray(op.remove)
      ? op.remove.filter((id): id is string => typeof id === "string" && !!id)
      : [],
  );
  const upsertIds = Array.isArray(op.upsert) ? dedupeStrings(op.upsert) : [];
  const upsertSet = new Set(upsertIds);
  const filtered = base.filter(
    (id) => !removeSet.has(id) && !upsertSet.has(id),
  );
  const prepend = op.prepend ?? PREPEND_COLLECTIONS.has(name);
  const combined = prepend
    ? [...upsertIds, ...filtered]
    : [...filtered, ...upsertIds];
  const next = limit ? combined.slice(0, limit) : combined;
  return { next, changed: current === null || !arraysEqual(current, next) };
}

function applyListOp(
  current: SyncListItem[] | null,
  op: ListOp,
): { next: SyncListItem[]; changed: boolean } {
  const base = current || [];
  let next: SyncListItem[];

  if (Array.isArray(op.replace)) {
    const seen = new Set<string>();
    next = [];
    for (const item of op.replace) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      next.push(item);
    }
  } else {
    const removeSet = new Set(Array.isArray(op.removeIds) ? op.removeIds : []);
    const map = new Map<string, SyncListItem>();
    for (const item of base) {
      if (item?.id && !removeSet.has(item.id)) {
        map.set(item.id, item);
      }
    }
    if (Array.isArray(op.upsert)) {
      for (const item of op.upsert) {
        if (!item?.id) continue;
        const prev = map.get(item.id);
        map.set(item.id, prev ? { ...prev, ...item } : item);
      }
    }
    next = Array.from(map.values());
  }

  return {
    next,
    changed: current === null || JSON.stringify(base) !== JSON.stringify(next),
  };
}

function hasAnyOps(ops?: SyncOps): boolean {
  if (!ops) return false;
  if (ops.collections && Object.keys(ops.collections).length > 0) return true;
  if (ops.tracks && Object.keys(ops.tracks).length > 0) return true;
  if (ops.lists) {
    for (const k of LIST_KEYS) {
      const op = ops.lists[k];
      if (!op) continue;
      if (
        Array.isArray(op.replace) ||
        (op.upsert && op.upsert.length > 0) ||
        (op.removeIds && op.removeIds.length > 0)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isListKey(name: string): name is ListKey {
  return name === "channels" || name === "playlists" || name === "albums";
}

function isReservedSyncKey(name: string): boolean {
  return (
    name === "meta" ||
    name === "tracks" ||
    name === "trackIds" ||
    name === "cached" ||
    name === "deletedCollections" ||
    name === "deletedTracks"
  );
}

/**
 * UserSyncDO — Single-table index-free SQLite Durable Object.
 *
 * Schema: `entries (key TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL)`
 * - Zero secondary indexes (avoids +1 row written per index on Cloudflare Free Tier).
 * - One monotonic integer `rev` per user DO (no wall-clock skew or LWW overwrites).
 * - 16 deterministic track buckets (`t:0`..`t:f`) keep writes to <= 18 rows per
 *   1,000-track import and idle pulls to 1 row read / 0 rows written.
 * - Lazily migrates legacy v1 normalized tables on first wake-up and drops them.
 */
export class UserSyncDO {
  private ctx: DurableObjectState;
  private sql: DurableObjectState["storage"]["sql"];
  private ready = false;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
  }

  private ensureReady(): SyncMeta | null {
    if (this.ready) return this.readMeta();
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS entries (
        key TEXT PRIMARY KEY,
        rev INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);

    const meta = this.readMeta();
    if (!meta) {
      this.migrateLegacyV1IfPresent();
      this.ready = true;
      return this.readMeta();
    }
    this.ready = true;
    return meta;
  }

  private getEntryRaw(key: string): { rev: number; data: string } | null {
    const rows = this.sql
      .exec<{ rev: number; data: string }>(
        "SELECT rev, data FROM entries WHERE key = ?",
        key,
      )
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  private getEntry<T>(key: string): T | null {
    const row = this.getEntryRaw(key);
    return row ? parseJson<T | null>(row.data, null) : null;
  }

  private setEntry(key: string, rev: number, value: unknown): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO entries (key, rev, data) VALUES (?, ?, ?)",
      key,
      rev,
      JSON.stringify(value),
    );
  }

  private deleteEntry(key: string): void {
    this.sql.exec("DELETE FROM entries WHERE key = ?", key);
  }

  private readMeta(): SyncMeta | null {
    const meta = this.getEntry<SyncMeta>("meta");
    return meta && typeof meta.rev === "number" ? meta : null;
  }

  /** One-time migration from legacy v1 tables into `entries`, then drops them. */
  private migrateLegacyV1IfPresent(): void {
    const legacyTables = new Set(
      this.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta','tracks','collections','deleted_tracks','deleted_collections','user_tracks')",
        )
        .toArray()
        .map((r) => r.name),
    );
    if (legacyTables.size === 0) return;

    const now = Date.now();
    const initialRev = 1;
    const buckets: Record<string, TrackBucket> = {};
    const colsToWrite: Record<string, string[]> = {};
    const listsToWrite: Partial<Record<ListKey, SyncListItem[]>> = {};
    const tombstones: TombstoneMap = {};
    let hasData = false;

    if (legacyTables.has("tracks")) {
      for (const row of this.sql
        .exec<{ id: string; data: string }>("SELECT id, data FROM tracks")
        .toArray()) {
        const parsed = parseJson<Record<string, unknown> | null>(
          row.data,
          null,
        );
        if (!parsed) continue;
        const clean = sanitizeTrack(row.id, parsed);
        if (!clean) continue;
        const b = trackBucket(clean.id);
        (buckets[b] ||= {})[clean.id] = clean;
        hasData = true;
      }
    }

    if (legacyTables.has("collections")) {
      for (const row of this.sql
        .exec<{ name: string; data: string }>(
          "SELECT name, data FROM collections",
        )
        .toArray()) {
        if (isReservedSyncKey(row.name)) continue;
        const parsed = parseJson<unknown>(row.data, null);
        if (!Array.isArray(parsed)) continue;
        if (isListKey(row.name)) {
          listsToWrite[row.name] = parsed as SyncListItem[];
          hasData = true;
        } else {
          const limit = row.name === "history" ? MAX_HISTORY_SIZE : undefined;
          colsToWrite[row.name] = dedupeStrings(parsed, limit);
          hasData = true;
        }
      }
    }

    if (legacyTables.has("deleted_collections")) {
      for (const row of this.sql
        .exec<{ name: string; deleted_at: number }>(
          "SELECT name, deleted_at FROM deleted_collections",
        )
        .toArray()) {
        if (isReservedSyncKey(row.name) || colsToWrite[row.name]) continue;
        if (now - (row.deleted_at || 0) <= TOMBSTONE_TTL_MS) {
          tombstones[row.name] = {
            rev: initialRev,
            deletedAt: row.deleted_at || now,
          };
        }
      }
    }

    this.ctx.storage.transactionSync(() => {
      if (hasData) {
        for (const [b, data] of Object.entries(buckets)) {
          this.setEntry(`t:${b}`, initialRev, data);
        }
        for (const [name, ids] of Object.entries(colsToWrite)) {
          this.setEntry(`c:${name}`, initialRev, ids);
        }
        for (const [k, items] of Object.entries(listsToWrite)) {
          this.setEntry(`l:${k}`, initialRev, items);
        }
        if (Object.keys(tombstones).length > 0) {
          this.setEntry("tombstones", initialRev, tombstones);
        }
        this.setEntry("meta", initialRev, {
          schema: 2,
          rev: initialRev,
          prunedAt: now,
        } satisfies SyncMeta);
      }

      for (const table of legacyTables) {
        this.sql.exec(`DROP TABLE IF EXISTS ${table}`);
      }
    });
  }

  private applySyncOps(
    meta: SyncMeta | null,
    ops: SyncOps,
    now: number,
  ): {
    meta: SyncMeta;
    mutated: boolean;
    written: Map<string, unknown>;
    deletedNames: Set<string>;
    tombstones: TombstoneMap | null;
  } {
    const baseRev = meta?.rev || 0;
    const nextRev = baseRev + 1;
    let mutated = false;
    let sawPotentialOrphans = false;
    let tombstonesDirty = false;
    let tombstones: TombstoneMap | null = null;
    const loadTombstones = (): TombstoneMap => {
      if (tombstones === null) {
        tombstones = this.getEntry<TombstoneMap>("tombstones") || {};
      }
      return tombstones;
    };

    const written = new Map<string, unknown>();
    const deletedNames = new Set<string>();

    // 1. Collections
    if (ops.collections) {
      for (const [name, op] of Object.entries(ops.collections)) {
        if (!name || isReservedSyncKey(name) || isListKey(name)) continue;
        const key = `c:${name}`;
        const current = this.getEntry<string[]>(key);
        const result = applyCollectionOp(current, op, name);
        if (!result.changed) continue;

        if ("deleted" in result) {
          this.deleteEntry(key);
          deletedNames.add(name);
          loadTombstones()[name] = { rev: nextRev, deletedAt: now };
          tombstonesDirty = true;
          sawPotentialOrphans = true;
        } else {
          this.setEntry(key, nextRev, result.next);
          written.set(key, result.next);
          const ts = this.getEntry<TombstoneMap>("tombstones");
          if (ts && name in ts) {
            tombstones = ts;
            delete tombstones[name];
            tombstonesDirty = true;
          }
          if (
            op.kind === "replace" ||
            (op.kind === "patch" && op.remove?.length)
          ) {
            sawPotentialOrphans = true;
          }
        }
        mutated = true;
      }
    }

    // 2. Lists (channels, playlists, albums)
    if (ops.lists) {
      for (const listKey of LIST_KEYS) {
        const op = ops.lists[listKey];
        if (!op) continue;
        const key = `l:${listKey}`;
        const current = this.getEntry<SyncListItem[]>(key);
        const { next, changed } = applyListOp(current, op);
        if (!changed) continue;
        this.setEntry(key, nextRev, next);
        written.set(key, next);
        mutated = true;
      }
    }

    // 3. Tracks grouped into 16 deterministic buckets
    if (ops.tracks) {
      const grouped: Record<string, SyncTrack[]> = {};
      for (const [rawId, rawTrack] of Object.entries(ops.tracks)) {
        const id = rawTrack?.id || rawId;
        const clean = sanitizeTrack(
          id,
          rawTrack as unknown as Record<string, unknown>,
        );
        if (!clean) continue;
        const b = trackBucket(clean.id);
        (grouped[b] ||= []).push(clean);
      }

      for (const [b, incoming] of Object.entries(grouped)) {
        const key = `t:${b}`;
        const bucket = this.getEntry<TrackBucket>(key) || {};
        let bucketDirty = false;
        for (const track of incoming) {
          if (!tracksEqual(bucket[track.id], track)) {
            bucket[track.id] = track;
            bucketDirty = true;
          }
        }
        if (bucketDirty) {
          this.setEntry(key, nextRev, bucket);
          written.set(key, bucket);
          mutated = true;
        }
      }
    }

    // 4. Lazy in-transaction tombstone pruning (zero idle alarm writes)
    let prunedAt = meta?.prunedAt || now;
    if (mutated && (tombstonesDirty || now - prunedAt > TOMBSTONE_TTL_MS)) {
      const ts = loadTombstones();
      for (const [name, entry] of Object.entries(ts)) {
        if (!entry || now - entry.deletedAt > TOMBSTONE_TTL_MS) {
          delete ts[name];
          tombstonesDirty = true;
        }
      }
      if (tombstonesDirty) {
        if (Object.keys(ts).length > 0) {
          this.setEntry("tombstones", nextRev, ts);
        } else {
          this.deleteEntry("tombstones");
        }
      }
    }

    // 5. Lazy unreferenced track GC (only on destructive writes & weekly interval)
    if (
      mutated &&
      sawPotentialOrphans &&
      now - prunedAt > TRACK_GC_INTERVAL_MS
    ) {
      const referenced = new Set<string>();
      const allRows = this.sql
        .exec<{ key: string; data: string }>(
          "SELECT key, data FROM entries WHERE key LIKE 'c:%' OR key LIKE 't:%'",
        )
        .toArray();
      let totalBucketTracks = 0;
      const bucketEntries: Array<{ key: string; data: TrackBucket }> = [];

      for (const row of allRows) {
        if (row.key.startsWith("c:")) {
          const ids = parseJson<string[]>(row.data, []);
          for (const id of ids) referenced.add(id);
        } else {
          const b = parseJson<TrackBucket>(row.data, {});
          totalBucketTracks += Object.keys(b).length;
          bucketEntries.push({ key: row.key, data: b });
        }
      }

      if (totalBucketTracks - referenced.size > TRACK_GC_MIN_EXCESS) {
        for (const { key, data } of bucketEntries) {
          let dirty = false;
          for (const id of Object.keys(data)) {
            if (!referenced.has(id)) {
              delete data[id];
              dirty = true;
            }
          }
          if (dirty) {
            if (Object.keys(data).length > 0) {
              this.setEntry(key, nextRev, data);
              written.set(key, data);
            } else {
              this.deleteEntry(key);
              written.delete(key);
            }
          }
        }
      }
      prunedAt = now;
    }

    const nextMeta: SyncMeta = mutated
      ? { schema: 2, rev: nextRev, prunedAt }
      : meta || { schema: 2, rev: 0, prunedAt: now };

    if (mutated) {
      this.setEntry("meta", nextRev, nextMeta);
    }

    return { meta: nextMeta, mutated, written, deletedNames, tombstones };
  }

  private collectEntries(
    rows: Array<{ key: string; rev: number; data: string }>,
    written: Map<string, unknown>,
    target: SyncResponse,
  ): void {
    for (const row of rows) {
      if (row.key === "meta" || row.key === "tombstones") continue;
      if (row.key.startsWith("c:")) {
        const name = row.key.slice(2);
        const val = written.has(row.key)
          ? (written.get(row.key) as string[])
          : parseJson<string[]>(row.data, []);
        (target.collections ||= {})[name] = val;
      } else if (row.key.startsWith("l:")) {
        const listKey = row.key.slice(2);
        if (!isListKey(listKey)) continue;
        const val = written.has(row.key)
          ? (written.get(row.key) as SyncListItem[])
          : parseJson<SyncListItem[]>(row.data, []);
        (target.lists ||= {})[listKey] = val;
      } else if (row.key.startsWith("t:")) {
        const val = written.has(row.key)
          ? (written.get(row.key) as TrackBucket)
          : parseJson<TrackBucket>(row.data, {});
        if (Object.keys(val).length > 0) {
          Object.assign((target.tracks ||= {}), val);
        }
      }
    }
  }

  private handleV2Sync(body: SyncRequest, meta: SyncMeta | null): Response {
    const now = Date.now();
    const serverRev = meta?.rev || 0;
    const sinceRev = Math.max(0, Math.floor(Number(body?.sinceRev) || 0));
    const ops = body?.ops;
    const hasOps = hasAnyOps(ops);

    // Idle pull: 1 PK read (`meta`), 0 rows written.
    if (!hasOps && serverRev > 0 && sinceRev === serverRev) {
      return new Response(
        JSON.stringify({
          rev: serverRev,
          changed: false,
        } satisfies SyncResponse),
        { status: 200, headers: JSON_HEADER },
      );
    }

    // Empty server peek: 1 PK read (`meta`), 0 rows written.
    if (!hasOps && serverRev === 0) {
      return new Response(
        JSON.stringify({
          rev: 0,
          changed: false,
          empty: true,
        } satisfies SyncResponse),
        { status: 200, headers: JSON_HEADER },
      );
    }

    const isReset = serverRev > 0 && sinceRev > serverRev;
    const isFullPull = sinceRev === 0 || isReset;

    const remoteRows =
      serverRev === 0 || (!isFullPull && sinceRev >= serverRev)
        ? []
        : isFullPull
          ? this.sql
              .exec<{ key: string; rev: number; data: string }>(
                "SELECT key, rev, data FROM entries WHERE key != 'meta'",
              )
              .toArray()
          : this.sql
              .exec<{ key: string; rev: number; data: string }>(
                "SELECT key, rev, data FROM entries WHERE key != 'meta' AND rev > ?",
                sinceRev,
              )
              .toArray();

    // Pure pull (no client ops): 0 rows written.
    if (!hasOps) {
      const response: SyncResponse = {
        rev: serverRev,
        changed: false,
        ...(isReset ? { reset: true } : {}),
      };
      this.collectEntries(remoteRows, new Map(), response);

      if (!isFullPull) {
        const tsRow = remoteRows.find((r) => r.key === "tombstones");
        if (tsRow) {
          const ts = parseJson<TombstoneMap>(tsRow.data, {});
          const deleted = Object.entries(ts)
            .filter(([, entry]) => entry?.rev > sinceRev)
            .map(([name]) => name);
          if (deleted.length > 0) response.deletedCollections = deleted;
        }
      }

      response.changed = Boolean(
        response.collections ||
        response.lists ||
        response.tracks ||
        response.deletedCollections,
      );

      return new Response(JSON.stringify(response), {
        status: 200,
        headers: JSON_HEADER,
      });
    }

    // Apply client ops atomically in one transaction.
    const result = this.ctx.storage.transactionSync(() =>
      this.applySyncOps(meta, ops!, now),
    );

    const response: SyncResponse = {
      rev: result.meta.rev,
      changed: false,
      ...(isReset ? { reset: true } : {}),
    };

    if (remoteRows.length > 0) {
      // Return post-merge values for every row that another device modified since `sinceRev`.
      const remainingRows = remoteRows.filter((row) => {
        if (row.key.startsWith("c:")) {
          return !result.deletedNames.has(row.key.slice(2));
        }
        return true;
      });
      this.collectEntries(remainingRows, result.written, response);

      if (!isFullPull) {
        const ts =
          result.tombstones ??
          (() => {
            const tsRow = remoteRows.find((r) => r.key === "tombstones");
            return tsRow ? parseJson<TombstoneMap>(tsRow.data, {}) : null;
          })();
        if (ts) {
          const deleted = Object.entries(ts)
            .filter(([, entry]) => entry?.rev > sinceRev)
            .map(([name]) => name);
          if (deleted.length > 0) response.deletedCollections = deleted;
        }
      }

      response.changed = Boolean(
        response.collections ||
        response.lists ||
        response.tracks ||
        response.deletedCollections,
      );
    }

    return new Response(JSON.stringify(response), {
      status: 200,
      headers: JSON_HEADER,
    });
  }

  // --- Legacy v1 compatibility shim (backed by the same `entries` table) ---

  private buildV1Snapshot() {
    const meta = this.readMeta();
    const rev = meta?.rev || 0;
    const v1Meta: Record<string, number> = { version: 5, tracks: rev };
    const tracks: TrackBucket = {};
    const snapshot: Record<string, unknown> = { meta: v1Meta, tracks };
    const trackIds: string[] = [];

    for (const row of this.sql
      .exec<{ key: string; rev: number; data: string }>(
        "SELECT key, rev, data FROM entries WHERE key != 'meta' AND key != 'tombstones'",
      )
      .toArray()) {
      if (row.key.startsWith("c:")) {
        const name = row.key.slice(2);
        snapshot[name] = parseJson<string[]>(row.data, []);
        v1Meta[name] = row.rev;
      } else if (row.key.startsWith("l:")) {
        const name = row.key.slice(2);
        snapshot[name] = parseJson<SyncListItem[]>(row.data, []);
        v1Meta[name] = row.rev;
      } else if (row.key.startsWith("t:")) {
        const bucket = parseJson<TrackBucket>(row.data, {});
        Object.assign(tracks, bucket);
        trackIds.push(...Object.keys(bucket));
      }
    }
    snapshot.trackIds = trackIds;
    return snapshot;
  }

  private handleV1Library(method: string, request: Request): Promise<Response> {
    if (method === "GET") {
      const hasData = Boolean(this.readMeta());
      const payload = hasData
        ? this.buildV1Snapshot()
        : { meta: { version: 5, tracks: 0 }, tracks: {} };
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: JSON_HEADER,
        }),
      );
    }

    if (method === "PUT") {
      return request.json().then((snapshot: any) => {
        const now = Date.now();
        const prev = this.readMeta();
        const nextRev = (prev?.rev || 0) + 1;
        const ops: SyncOps = { collections: {}, lists: {}, tracks: {} };

        for (const [k, v] of Object.entries(snapshot || {})) {
          if (isReservedSyncKey(k) || !Array.isArray(v)) continue;
          if (isListKey(k)) {
            ops.lists![k] = { replace: v as SyncListItem[] };
          } else {
            ops.collections![k] = { kind: "replace", ids: v as string[] };
          }
        }
        if (snapshot?.tracks && typeof snapshot.tracks === "object") {
          ops.tracks = snapshot.tracks as Record<string, SyncTrack>;
        }

        this.ctx.storage.transactionSync(() => {
          const existingKeys = this.sql
            .exec<{ key: string }>(
              "SELECT key FROM entries WHERE key LIKE 'c:%' OR key LIKE 'l:%' OR key LIKE 't:%' OR key = 'tombstones'",
            )
            .toArray();
          for (const row of existingKeys) {
            this.deleteEntry(row.key);
          }
          this.applySyncOps(
            { schema: 2, rev: nextRev - 1, prunedAt: now },
            ops,
            now,
          );
        });

        return new Response(null, { status: 204, headers: JSON_HEADER });
      });
    }

    return Promise.resolve(
      new Response(`Method ${method} not allowed`, { status: 405 }),
    );
  }

  private async handleV1Sync(
    method: string,
    request: Request,
  ): Promise<Response> {
    const meta = this.readMeta();
    const rev = meta?.rev || 0;

    if (method === "GET") {
      if (!rev) {
        return new Response("No library found. Perform a full sync first.", {
          status: 404,
          headers: JSON_HEADER,
        });
      }
      return new Response(JSON.stringify({ version: 5, tracks: rev }), {
        status: 200,
        headers: JSON_HEADER,
      });
    }

    if (method === "POST") {
      if (!rev) {
        return new Response("No library found.", {
          status: 404,
          headers: JSON_HEADER,
        });
      }
      const snapshot = this.buildV1Snapshot() as {
        meta: Record<string, number>;
        tracks: TrackBucket;
        trackIds: string[];
        [k: string]: unknown;
      };
      const updatedCollections: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(snapshot)) {
        if (!isReservedSyncKey(k) && Array.isArray(v)) {
          updatedCollections[k] = v;
        }
      }
      const ts = this.getEntry<TombstoneMap>("tombstones") || {};
      return new Response(
        JSON.stringify({
          serverMeta: snapshot.meta,
          delta: {
            meta: snapshot.meta,
            addedOrUpdatedTracks: snapshot.tracks,
            trackIds: snapshot.trackIds,
            deletedTrackIds: [],
            updatedCollections,
            deletedCollectionNames: Object.keys(ts),
          },
          fullSyncRequired: false,
          isFullTrackSync: true,
        }),
        { status: 200, headers: JSON_HEADER },
      );
    }

    if (method === "PUT") {
      const delta = (await request.json()) as {
        addedOrUpdatedTracks?: Record<string, SyncTrack>;
        updatedCollections?: Record<string, unknown[]>;
        deletedCollectionNames?: string[];
      };
      const ops: SyncOps = { collections: {}, lists: {}, tracks: {} };

      if (delta.addedOrUpdatedTracks) {
        ops.tracks = delta.addedOrUpdatedTracks;
      }
      if (delta.updatedCollections) {
        for (const [k, v] of Object.entries(delta.updatedCollections)) {
          if (isReservedSyncKey(k) || !Array.isArray(v)) continue;
          if (isListKey(k)) {
            ops.lists![k] = { replace: v as SyncListItem[] };
          } else {
            ops.collections![k] = { kind: "replace", ids: v as string[] };
          }
        }
      }
      if (delta.deletedCollectionNames) {
        for (const name of delta.deletedCollectionNames) {
          if (!isReservedSyncKey(name) && !isListKey(name)) {
            ops.collections![name] = { kind: "delete" };
          }
        }
      }

      const result = this.ctx.storage.transactionSync(() =>
        this.applySyncOps(meta, ops, Date.now()),
      );
      return new Response(
        JSON.stringify({
          serverMeta: { version: 5, tracks: result.meta.rev },
        }),
        { status: 200, headers: JSON_HEADER },
      );
    }

    return new Response(`Method ${method} not allowed`, { status: 405 });
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const initialMeta = this.ensureReady();
      const url = new URL(request.url);
      const p = url.pathname.replace(/^\/api\//, "").replace(/^\/+/, "");
      const m = request.method;

      if (p === "v2/sync" || p.startsWith("v2/sync/")) {
        if (m !== "POST") {
          return new Response(`Method ${m} not allowed`, { status: 405 });
        }
        const body = (await request.json().catch(() => ({}))) as SyncRequest;
        return this.handleV2Sync(body, initialMeta);
      }

      if (p.startsWith("library")) {
        return await this.handleV1Library(m, request);
      }

      if (p.startsWith("sync")) {
        return await this.handleV1Sync(m, request);
      }

      return new Response("Not Found", { status: 404 });
    } catch (err: unknown) {
      console.error("[userSync] fetch error:", err);
      const msg = err instanceof Error ? err.message : "UserSync error";
      const isQuota =
        msg.toLowerCase().includes("quota") ||
        msg.toLowerCase().includes("limit") ||
        msg.toLowerCase().includes("full");
      return new Response(
        JSON.stringify({
          error: isQuota ? "Sync storage quota temporarily exceeded" : msg,
        }),
        {
          status: isQuota ? 429 : 500,
          headers: JSON_HEADER,
        },
      );
    }
  }
}
