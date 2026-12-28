import { describe, expect, test, beforeEach } from "bun:test";
import type { D1Database } from "@cloudflare/workers-types";
import {
  MAX_INSERT_BATCH,
  SQL_CHUNK_SIZE,
  getSharedTracks,
  resetSharedTracksSchemaCacheForTests,
  upsertSharedTracks,
} from "../src/backend/sharedTracks";

function createMockD1() {
  const rows = new Map<string, any>();
  const executedSql: string[] = [];
  const selectChunkSizes: number[] = [];
  let shouldThrowOnBatch = false;
  let shouldThrowOnSelect = false;

  const db = {
    async exec(sql: string) {
      executedSql.push(sql);
      return { count: 0, duration: 0 };
    },
    prepare(sql: string) {
      return {
        bind(...params: any[]) {
          return {
            _sql: sql,
            _params: params,
            async all() {
              if (shouldThrowOnSelect)
                throw new Error("D1 read quota exceeded");
              selectChunkSizes.push(params.length);
              const results = params.map((id) => rows.get(id)).filter(Boolean);
              return { results };
            },
          };
        },
      };
    },
    async batch(statements: any[]) {
      if (shouldThrowOnBatch) throw new Error("D1 write quota exceeded");
      for (const st of statements) {
        executedSql.push(st._sql);
        const [
          id,
          title,
          author,
          author_id,
          duration,
          album_id,
          album_title,
          img,
          updated_at,
        ] = st._params;
        // Simulate INSERT OR IGNORE
        if (!rows.has(id)) {
          rows.set(id, {
            id,
            title,
            author,
            author_id,
            duration,
            album_id,
            album_title,
            img,
            updated_at,
          });
        }
      }
      return [];
    },
  } as unknown as D1Database;

  return {
    db,
    rows,
    executedSql,
    selectChunkSizes,
    setThrowOnBatch(v: boolean) {
      shouldThrowOnBatch = v;
    },
    setThrowOnSelect(v: boolean) {
      shouldThrowOnSelect = v;
    },
  };
}

describe("sharedTracks (D1)", () => {
  beforeEach(() => {
    resetSharedTracksSchemaCacheForTests();
  });

  test("upsertSharedTracks uses INSERT OR IGNORE and never overwrites", async () => {
    const mock = createMockD1();

    const first = await upsertSharedTracks(mock.db, [
      {
        id: "trk00000001",
        title: "Original Title",
        author: "Artist A",
        duration: "3:10",
      },
    ]);
    expect(first).toEqual(["trk00000001"]);

    await upsertSharedTracks(mock.db, [
      {
        id: "trk00000001",
        title: "Overwritten Title",
        author: "Artist B",
        duration: "3:10",
      },
    ]);

    expect(mock.rows.get("trk00000001")?.title).toBe("Original Title");
    expect(
      mock.executedSql.some((s) => s.includes("INSERT OR IGNORE INTO tracks")),
    ).toBe(true);
  });

  test("upsertSharedTracks enforces MAX_INSERT_BATCH cap and skips invalid items", async () => {
    const mock = createMockD1();
    const many = Array.from({ length: MAX_INSERT_BATCH + 25 }, (_, i) => ({
      id: `trk${String(i).padStart(8, "0")}`,
      title: `Song ${i}`,
    }));
    many.unshift({ id: "", title: "Missing ID" });
    many.unshift({ id: "missingTitle", title: "" });

    const accepted = await upsertSharedTracks(mock.db, many);
    expect(accepted).toHaveLength(MAX_INSERT_BATCH);
    expect(mock.rows.size).toBe(MAX_INSERT_BATCH);
  });

  test("upsertSharedTracks fails gracefully on quota error", async () => {
    const mock = createMockD1();
    mock.setThrowOnBatch(true);

    const accepted = await upsertSharedTracks(mock.db, [
      { id: "trk00000001", title: "Song" },
    ]);
    expect(accepted).toEqual([]);
  });

  test("getSharedTracks deduplicates and chunks queries <= SQL_CHUNK_SIZE", async () => {
    const mock = createMockD1();
    const ids = Array.from(
      { length: 120 },
      (_, i) => `id${String(i).padStart(9, "0")}`,
    );
    await upsertSharedTracks(
      mock.db,
      ids.slice(0, 100).map((id) => ({
        id,
        title: `Title ${id}`,
        author: "A",
        duration: "2:00",
      })),
    );

    const result = await getSharedTracks(mock.db, [...ids, ids[0], ids[1]]);
    expect(Object.keys(result)).toHaveLength(100);
    expect(mock.selectChunkSizes.every((size) => size <= SQL_CHUNK_SIZE)).toBe(
      true,
    );
    expect(mock.selectChunkSizes).toEqual([50, 50, 20]);
  });

  test("getSharedTracks fails gracefully on DB error", async () => {
    const mock = createMockD1();
    mock.setThrowOnSelect(true);

    const result = await getSharedTracks(mock.db, ["trk00000001"]);
    expect(result).toEqual({});
  });
});
