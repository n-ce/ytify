import type { D1Database } from "@cloudflare/workers-types";

export interface SharedTrackInput {
  id: string;
  title?: string;
  author?: string;
  authorId?: string;
  duration?: string;
  albumId?: string;
  albumTitle?: string;
  img?: string;
  modified?: number;
}

export interface SharedTrackRecord {
  id: string;
  title: string;
  author: string;
  authorId: string;
  duration: string;
  albumId?: string;
  albumTitle?: string;
  img?: string;
  modified: number;
}

/** Cloudflare SQLite hard limit is 99 bind variables; 50 is safe. */
export const SQL_CHUNK_SIZE = 50;

/** Hard per-request cap on new inserts to prevent runaway clients burning D1 write quota. */
export const MAX_INSERT_BATCH = 100;

/** Hard per-request cap on batch reads. */
export const MAX_READ_BATCH = 200;

let schemaReady = false;

export const SHARED_TRACKS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  author_id TEXT NOT NULL DEFAULT '',
  duration TEXT NOT NULL,
  album_id TEXT,
  album_title TEXT,
  img TEXT,
  updated_at INTEGER NOT NULL
);
`;

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  await db.exec(SHARED_TRACKS_SCHEMA_SQL);
  schemaReady = true;
}

export function resetSharedTracksSchemaCacheForTests(): void {
  schemaReady = false;
}

/**
 * Inserts new tracks into the shared D1 `tracks` table using `INSERT OR IGNORE`.
 * Never overwrites existing rows, caps inserts at `MAX_INSERT_BATCH`, and fails
 * gracefully (returns `[]`) on quota or transient DB errors so user sync is never blocked.
 */
export async function upsertSharedTracks(
  db: D1Database,
  tracks: SharedTrackInput[],
): Promise<string[]> {
  const valid = tracks
    .filter(
      (t): t is SharedTrackInput & { id: string; title: string } =>
        Boolean(t?.id && typeof t.id === "string" && t.title),
    )
    .slice(0, MAX_INSERT_BATCH);

  if (valid.length === 0) return [];

  const now = Date.now();
  try {
    await ensureSchema(db);
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO tracks (id, title, author, author_id, duration, album_id, album_title, img, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    await db.batch(
      valid.map((t) =>
        stmt.bind(
          t.id,
          t.title,
          t.author || "",
          t.authorId || "",
          t.duration || "",
          t.albumId ?? null,
          t.albumTitle ?? null,
          t.img ?? null,
          t.modified || now,
        ),
      ),
    );
    return valid.map((t) => t.id);
  } catch (err) {
    console.warn("[sharedTracks] D1 upsert skipped:", err);
    return [];
  }
}

/**
 * Fetches track metadata from the shared D1 `tracks` table by primary key `id`.
 * Deduplicates and chunks queries into batches of `SQL_CHUNK_SIZE` (<= 50).
 */
export async function getSharedTracks(
  db: D1Database,
  ids: string[],
): Promise<Record<string, SharedTrackRecord>> {
  const uniqueIds = Array.from(
    new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0)),
  ).slice(0, MAX_READ_BATCH);

  if (uniqueIds.length === 0) return {};

  const result: Record<string, SharedTrackRecord> = {};
  try {
    await ensureSchema(db);
    for (let i = 0; i < uniqueIds.length; i += SQL_CHUNK_SIZE) {
      const slice = uniqueIds.slice(i, i + SQL_CHUNK_SIZE);
      const placeholders = slice.map(() => "?").join(",");
      const { results } = await db
        .prepare(
          `SELECT id, title, author, author_id, duration, album_id, album_title, img, updated_at
           FROM tracks WHERE id IN (${placeholders})`,
        )
        .bind(...slice)
        .all<{
          id: string;
          title: string;
          author: string;
          author_id: string;
          duration: string;
          album_id: string | null;
          album_title: string | null;
          img: string | null;
          updated_at: number;
        }>();

      for (const row of results || []) {
        const record: SharedTrackRecord = {
          id: row.id,
          title: row.title,
          author: row.author,
          authorId: row.author_id || "",
          duration: row.duration,
          modified: row.updated_at,
        };
        if (row.album_id) record.albumId = row.album_id;
        if (row.album_title) record.albumTitle = row.album_title;
        if (row.img) record.img = row.img;
        result[row.id] = record;
      }
    }
  } catch (err) {
    console.warn("[sharedTracks] D1 read failed:", err);
  }

  return result;
}
