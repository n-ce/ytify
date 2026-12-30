import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import {
  UserSyncDO,
  trackBucket,
  type SyncRequest,
  type SyncResponse,
  type SyncTrack,
} from "../src/backend/UserSyncDO";
import worker from "../src/backend/worker";

interface MeteredState {
  db: DatabaseSync;
  state: any;
  rowsRead: number;
  rowsWritten: number;
  resetCounts: () => void;
}

/**
 * Wraps `node:sqlite` with approximate Cloudflare DO SQLite row read/write counters:
 * - SELECT counts returned rows (plus 1 when a table scan returns 0 rows via sqlite_master/WHERE)
 * - INSERT/REPLACE/DELETE/UPDATE counts `changes` (or 1 for DDL/empty writes)
 */
function createMeteredState(): MeteredState {
  const db = new DatabaseSync(":memory:");
  const metered: MeteredState = {
    db,
    rowsRead: 0,
    rowsWritten: 0,
    resetCounts() {
      metered.rowsRead = 0;
      metered.rowsWritten = 0;
    },
    state: {
      storage: {
        sql: {
          exec(query: string, ...bindings: any[]) {
            const trimmed = query.trim();
            if (trimmed.toUpperCase().startsWith("SELECT")) {
              const rows = db.prepare(query).all(...bindings) as any[];
              metered.rowsRead += rows.length;
              return {
                toArray: () => rows,
                one: () => {
                  if (rows.length !== 1) {
                    throw new Error(
                      `SqlStorageCursor.one() expected 1 row, got ${rows.length}`,
                    );
                  }
                  return rows[0];
                },
              };
            }
            if (bindings.length > 0) {
              const info = db.prepare(query).run(...bindings) as {
                changes?: number | bigint;
              };
              const changes = Number(info?.changes ?? 0);
              metered.rowsWritten += changes;
            } else {
              db.exec(query);
            }
            return { toArray: () => [], one: () => undefined };
          },
        },
        transactionSync<T>(closure: () => T): T {
          db.exec("BEGIN");
          try {
            const res = closure();
            db.exec("COMMIT");
            return res;
          } catch (e) {
            db.exec("ROLLBACK");
            throw e;
          }
        },
      },
    },
  };
  return metered;
}

async function v2Sync(
  instance: UserSyncDO,
  body: SyncRequest,
  url = "https://api.ytify.pp.ua/api/v2/sync",
): Promise<SyncResponse> {
  const res = await instance.fetch(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as SyncResponse;
}

const makeTrack = (id: string, title = `Track ${id}`): SyncTrack => ({
  id,
  title,
  duration: "03:20",
  author: "Artist - Topic",
  authorId: "UC1234567890",
  img: "/thumb123",
  albumId: "MPREb123",
  albumTitle: "Album Title",
  modified: 1_700_000_000_000,
});

describe("UserSyncDO v2 (single-table bucketed entries + monotonic rev)", () => {
  test("trackBucket deterministically spreads 1,000 IDs across all 16 buckets", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 1000; i++) {
      const id = `vid${String(i).padStart(8, "0")}`;
      const b = trackBucket(id);
      expect(b).toMatch(/^[0-9a-f]$/);
      expect(trackBucket(id)).toBe(b);
      counts.set(b, (counts.get(b) || 0) + 1);
    }
    expect(counts.size).toBe(16);
    for (const c of counts.values()) {
      expect(c).toBeGreaterThan(20);
      expect(c).toBeLessThan(120);
    }
  });

  test("empty server peek costs 0 writes and returns empty: true", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);
    const res = await v2Sync(doInst, { sinceRev: 0 });
    expect(res).toEqual({ rev: 0, changed: false, empty: true });
    expect(m.rowsWritten).toBe(0);
  });

  test("single-track edit writes <= 3 rows and idle pull reads 1 row / writes 0 rows", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);

    // Warm schema once
    await v2Sync(doInst, { sinceRev: 0 });
    m.resetCounts();

    const first = await v2Sync(doInst, {
      sinceRev: 0,
      ops: {
        collections: {
          favorites: { kind: "patch", upsert: ["trackAAAAAA"], prepend: true },
        },
        tracks: {
          trackAAAAAA: makeTrack("trackAAAAAA"),
        },
      },
    });
    expect(first.rev).toBe(1);
    expect(first.changed).toBe(false);
    expect(m.rowsWritten).toBeLessThanOrEqual(3);

    // Idle pull at current rev
    m.resetCounts();
    const idle = await v2Sync(doInst, { sinceRev: 1 });
    expect(idle).toEqual({ rev: 1, changed: false });
    expect(m.rowsRead).toBe(1);
    expect(m.rowsWritten).toBe(0);

    // Re-pushing identical track & collection is a no-op (0 writes!)
    m.resetCounts();
    const noop = await v2Sync(doInst, {
      sinceRev: 1,
      ops: {
        collections: {
          favorites: { kind: "patch", upsert: ["trackAAAAAA"], prepend: true },
        },
        tracks: {
          trackAAAAAA: makeTrack("trackAAAAAA"),
        },
      },
    });
    expect(noop).toEqual({ rev: 1, changed: false });
    expect(m.rowsWritten).toBe(0);
  });

  test("1,000-track initial sync writes <= 18 rows", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);
    await v2Sync(doInst, { sinceRev: 0 });
    m.resetCounts();

    const ids: string[] = [];
    const tracks: Record<string, SyncTrack> = {};
    for (let i = 0; i < 1000; i++) {
      const id = `trk${String(i).padStart(8, "0")}`;
      ids.push(id);
      tracks[id] = makeTrack(id);
    }

    const res = await v2Sync(doInst, {
      sinceRev: 0,
      ops: {
        collections: { favorites: { kind: "replace", ids } },
        tracks,
      },
    });
    expect(res.rev).toBe(1);
    expect(m.rowsWritten).toBeLessThanOrEqual(18);
  });

  test("concurrent offline edits on two devices merge without data loss", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);

    // Shared baseline at rev 1
    const base = await v2Sync(doInst, {
      sinceRev: 0,
      ops: {
        collections: { favorites: { kind: "replace", ids: ["base0000001"] } },
        tracks: { base0000001: makeTrack("base0000001", "Base") },
      },
    });
    expect(base.rev).toBe(1);

    // Device A (from rev 1) adds X to favorites
    const resA = await v2Sync(doInst, {
      sinceRev: 1,
      ops: {
        collections: {
          favorites: { kind: "patch", upsert: ["devA0000001"], prepend: true },
        },
        tracks: { devA0000001: makeTrack("devA0000001", "From A") },
      },
    });
    expect(resA.rev).toBe(2);
    expect(resA.changed).toBe(false);

    // Device B (still at rev 1!) adds Y to favorites and Z to history
    const resB = await v2Sync(doInst, {
      sinceRev: 1,
      ops: {
        collections: {
          favorites: { kind: "patch", upsert: ["devB0000001"], prepend: true },
          history: { kind: "patch", upsert: ["devB0000002"], prepend: true },
        },
        tracks: {
          devB0000001: makeTrack("devB0000001", "From B"),
          devB0000002: makeTrack("devB0000002", "History B"),
        },
      },
    });
    expect(resB.rev).toBe(3);
    expect(resB.changed).toBe(true);
    // Device B receives merged favorites containing BOTH devA and devB and base
    expect(resB.collections?.favorites).toEqual([
      "devB0000001",
      "devA0000001",
      "base0000001",
    ]);
    expect(resB.tracks?.devA0000001?.title).toBe("From A");

    // Device A pulls from rev 2 and gets merged favorites + history + B's tracks
    const pullA = await v2Sync(doInst, { sinceRev: 2 });
    expect(pullA.rev).toBe(3);
    expect(pullA.changed).toBe(true);
    expect(pullA.collections?.favorites).toEqual([
      "devB0000001",
      "devA0000001",
      "base0000001",
    ]);
    expect(pullA.collections?.history).toEqual(["devB0000002"]);
    expect(pullA.tracks?.devB0000001?.title).toBe("From B");
    expect(pullA.tracks?.devB0000002?.title).toBe("History B");
  });

  test("rename emits tombstone for old name and ignores cached collection", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);

    await v2Sync(doInst, {
      sinceRev: 0,
      ops: {
        collections: {
          oldMix: { kind: "replace", ids: ["a0000000001"] },
          cached: { kind: "replace", ids: ["secret00001"] },
        },
        tracks: { a0000000001: makeTrack("a0000000001") },
      },
    });

    const renamed = await v2Sync(doInst, {
      sinceRev: 1,
      ops: {
        collections: {
          oldMix: { kind: "delete" },
          newMix: { kind: "replace", ids: ["a0000000001"] },
        },
      },
    });
    expect(renamed.rev).toBe(2);

    const pull = await v2Sync(doInst, { sinceRev: 1 });
    expect(pull.deletedCollections).toEqual(["oldMix"]);
    expect(pull.collections?.newMix).toEqual(["a0000000001"]);
    expect(pull.collections?.cached).toBeUndefined();
    expect(pull.collections?.oldMix).toBeUndefined();
  });

  test("caps history at 1,000 entries and handles sinceRev > serverRev reset", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);

    const bigHistory = Array.from(
      { length: 1200 },
      (_, i) => `h${String(i).padStart(10, "0")}`,
    );
    const push = await v2Sync(doInst, {
      sinceRev: 0,
      ops: { collections: { history: { kind: "replace", ids: bigHistory } } },
    });
    expect(push.rev).toBe(1);

    const reset = await v2Sync(doInst, { sinceRev: 99 });
    expect(reset.rev).toBe(1);
    expect(reset.reset).toBe(true);
    expect(reset.changed).toBe(true);
    expect(reset.collections?.history).toHaveLength(1000);
    expect(reset.collections?.history?.[0]).toBe("h0000000000");
  });

  test("lazily migrates legacy v1 tables into entries and drops old tables", async () => {
    const m = createMeteredState();
    m.db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER);
      CREATE TABLE tracks (id TEXT PRIMARY KEY, data TEXT, modified INTEGER);
      CREATE TABLE collections (name TEXT PRIMARY KEY, data TEXT, modified INTEGER);
      CREATE TABLE deleted_tracks (id TEXT PRIMARY KEY, deleted_at INTEGER);
      CREATE TABLE deleted_collections (name TEXT PRIMARY KEY, deleted_at INTEGER);
      CREATE TABLE user_tracks (track_id TEXT PRIMARY KEY, added_at INTEGER);
    `);
    m.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
      .run("version", 5);
    m.db
      .prepare("INSERT INTO tracks (id, data, modified) VALUES (?, ?, ?)")
      .run(
        "leg00000001",
        JSON.stringify(makeTrack("leg00000001", "Legacy")),
        10,
      );
    m.db
      .prepare("INSERT INTO user_tracks (track_id, added_at) VALUES (?, ?)")
      .run("leg00000001", 10);
    m.db
      .prepare(
        "INSERT INTO collections (name, data, modified) VALUES (?, ?, ?)",
      )
      .run("favorites", JSON.stringify(["leg00000001"]), 10);
    m.db
      .prepare(
        "INSERT INTO collections (name, data, modified) VALUES (?, ?, ?)",
      )
      .run(
        "albums",
        JSON.stringify([{ id: "MPREb1", name: "Alb", img: "/a", author: "A" }]),
        10,
      );
    m.db
      .prepare(
        "INSERT INTO deleted_collections (name, deleted_at) VALUES (?, ?)",
      )
      .run("oldCol", Date.now());

    const doInst = new UserSyncDO(m.state);
    const pull = await v2Sync(doInst, { sinceRev: 0 });
    expect(pull.rev).toBe(1);
    expect(pull.changed).toBe(true);
    expect(pull.collections?.favorites).toEqual(["leg00000001"]);
    expect(pull.lists?.albums).toHaveLength(1);
    expect(pull.tracks?.leg00000001?.title).toBe("Legacy");

    const remainingTables = m.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    expect(remainingTables.map((r) => r.name)).toEqual(["entries"]);

    // Subsequent cold wake-up only reads 1 meta row!
    m.resetCounts();
    const coldInst = new UserSyncDO(m.state);
    const idle = await v2Sync(coldInst, { sinceRev: 1 });
    expect(idle).toEqual({ rev: 1, changed: false });
    expect(m.rowsRead).toBe(1);
    expect(m.rowsWritten).toBe(0);
  });

  test("prunes expired tombstones (>30d) lazily on write", async () => {
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);

    await v2Sync(doInst, {
      sinceRev: 0,
      ops: { collections: { temp: { kind: "replace", ids: ["x1"] } } },
    });
    await v2Sync(doInst, {
      sinceRev: 1,
      ops: { collections: { temp: { kind: "delete" } } },
    });

    // Backdate tombstone and meta.prunedAt beyond 30 days
    const past = Date.now() - 31 * 86400_000;
    const oldTs = { temp: { rev: 2, deletedAt: past } };
    m.db
      .prepare("UPDATE entries SET data = ? WHERE key = 'tombstones'")
      .run(JSON.stringify(oldTs));
    m.db
      .prepare("UPDATE entries SET data = ? WHERE key = 'meta'")
      .run(JSON.stringify({ schema: 2, rev: 2, prunedAt: past }));

    // Any subsequent write prunes the expired tombstone entry
    await v2Sync(doInst, {
      sinceRev: 2,
      ops: { collections: { fresh: { kind: "replace", ids: ["y1"] } } },
    });

    const row = m.db
      .prepare("SELECT data FROM entries WHERE key = 'tombstones'")
      .all();
    expect(row).toHaveLength(0);
  });

  test("worker /api/v2/sync enforces header auth and /api/syncHash skips external email verifier", async () => {
    const validHash = "a".repeat(64);
    const m = createMeteredState();
    const doInst = new UserSyncDO(m.state);
    const env = {
      USER_SYNC_DO: {
        idFromName: (name: string) => ({ toString: () => name }),
        get: () => ({ fetch: (req: Request) => doInst.fetch(req) }),
      },
    } as any;

    const unauth = await worker.fetch(
      new Request("https://api.ytify.pp.ua/api/v2/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sinceRev: 0 }),
      }),
      env,
      {} as any,
    );
    expect(unauth.status).toBe(401);

    const badMethod = await worker.fetch(
      new Request("https://api.ytify.pp.ua/api/v2/sync", {
        method: "GET",
        headers: { Authorization: `Bearer ${validHash}` },
      }),
      env,
      {} as any,
    );
    expect(badMethod.status).toBe(405);

    const ok = await worker.fetch(
      new Request("https://api.ytify.pp.ua/api/v2/sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${validHash}`,
        },
        body: JSON.stringify({ sinceRev: 0 }),
      }),
      env,
      {} as any,
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(ok.headers.get("Access-Control-Allow-Headers")).toContain(
      "Authorization",
    );
    expect(await ok.json()).toEqual({ rev: 0, changed: false, empty: true });

    // Confirm /api/syncHash works offline without calling external verifier
    const origFetch = globalThis.fetch;
    let externalCalled = false;
    globalThis.fetch = (async () => {
      externalCalled = true;
      throw new Error("should not call external fetch");
    }) as any;
    try {
      const hashRes = await worker.fetch(
        new Request("https://api.ytify.pp.ua/api/syncHash", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "user@example.com", password: "pw" }),
        }),
        env,
        {} as any,
      );
      expect(hashRes.status).toBe(200);
      expect(await hashRes.text()).toMatch(/^[a-f0-9]{64}$/);
      expect(externalCalled).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
