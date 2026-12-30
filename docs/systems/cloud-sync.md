# Cloud Sync Specification (v2)

## Purpose

Enable low-write, conflict-resilient synchronization of a user's ytify library across devices using a single-table, index-free Cloudflare Durable Object (`UserSyncDO`), tailored to stay far below Cloudflare Workers Free Plan SQLite limits (**100,000 rows written / day**, **5,000,000 rows read / day**).

For the full cross-system topology, see [`docs/systems/architecture.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/architecture.md).

---

## Architecture Overview

### Server: Single-Table Bucketed Durable Object (`src/backend/UserSyncDO.ts`)

```sql
CREATE TABLE IF NOT EXISTS entries (
  key TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  data TEXT NOT NULL
);
```

- **Zero secondary indexes**: Every secondary SQLite index adds +1 row written per write on Cloudflare. Lookups use `PRIMARY KEY` reads or a tiny scan of `<= ~40` rows (`meta`, collections, 3 lists, 16 track buckets, `tombstones`).
- **Monotonic integer `rev`**: One strictly increasing revision per user DO replaces wall-clock comparisons, clock-skew bugs, and per-key `meta[key]` timestamps.
- **16 deterministic track buckets (`t:0`..`t:f`)**: Track IDs map via 32-bit FNV-1a (`trackBucket(id)`). A 1,000-track library spreads to ~63 tracks (~10 KB) per row — ~800× under the 8 MB DO SQLite row limit — cutting initial sync writes from **~3,015 rows** to **<= 18 rows**.
- **Key layout**:
  - `meta` → `{ schema: 2, rev, prunedAt }`
  - `c:<name>` → `string[]` (`history` capped at 1,000; `cached` rejected server-side)
  - `l:channels` / `l:playlists` / `l:albums` → `SyncListItem[]`
  - `t:<0-f>` → `Record<string, SyncTrack>` (sanitized canonical fields only)
  - `tombstones` → `Record<string, { rev, deletedAt }>` (lazily pruned in-tx once `> 30 days` old — zero idle `setAlarm()` writes)
- **Lazy unreferenced-track GC**: On destructive collection writes after a 7-day interval, tracks unreferenced by any `c:*` are dropped from `t:*` when excess exceeds 100 tracks.
- **One-time lazy v1 migration**: If `meta` is absent in `entries` and legacy tables (`meta`, `tracks`, `user_tracks`, `collections`, `deleted_tracks`, `deleted_collections`) exist, `UserSyncDO` packs them into `entries` at `rev: 1` inside one transaction and drops the legacy tables. Subsequent cold wake-ups execute **1 PK read, 0 writes**.
- **Legacy v1 compatibility**: `/api/sync/:hash` and `/api/library/:hash` remain routed through a thin `entries`-backed shim so un-refreshed cached PWAs keep working without duplicate SQL tables or `X-Shared-Tracks-Only` metadata loss.

---

## Requirements & Protocol

### REQ-CS-001: Header-Based Authentication

- `POST /api/syncHash` derives `SHA-256(lower(email)|password)` locally using regex validation + Web Crypto (**no external email verifier dependency**).
- `POST /api/v2/sync` reads the 64-char lowercase hex hash from `Authorization: Bearer <hash>` (or `x-ytify-token`). Credentials are no longer exposed in URL paths.
- Worker returns `401` on missing/invalid tokens, `405` on non-`POST`, and `Cache-Control: no-store`.

### REQ-CS-002: Single-Endpoint Protocol (`POST /api/v2/sync`)

```ts
type CollectionOp =
  | { kind: "patch"; upsert?: string[]; remove?: string[]; prepend?: boolean }
  | { kind: "replace"; ids: string[] }
  | { kind: "delete" };

interface SyncRequest {
  sinceRev: number; // 0 on initial sync / account switch / client upgrade
  ops?: {
    collections?: Record<string, CollectionOp>;
    lists?: Partial<
      Record<
        "channels" | "playlists" | "albums",
        {
          upsert?: SyncListItem[];
          removeIds?: string[];
          replace?: SyncListItem[];
        }
      >
    >;
    tracks?: Record<string, SyncTrack>;
  };
}

interface SyncResponse {
  rev: number;
  changed: boolean;
  empty?: boolean; // true when server has no data yet (sinceRev: 0 peek)
  reset?: boolean; // true when sinceRev > serverRev (server wiped/reset)
  collections?: Record<string, string[]>;
  lists?: Partial<Record<"channels" | "playlists" | "albums", SyncListItem[]>>;
  tracks?: Record<string, SyncTrack>;
  deletedCollections?: string[];
}
```

### REQ-CS-003: Seamless Concurrent Merging

- **Idle check** (`!ops && sinceRev === serverRev`): **1 row read, 0 rows written**, returns `{ rev, changed: false }`.
- **No-op push**: Identical collections/lists/tracks skip writing and do not bump `rev`.
- **Concurrent offline edits**: Device A (from `rev: 1`) adds `X` to `favorites` (`rev: 2`); Device B (also from `rev: 1`) adds `Y` to `favorites` and `Z` to `history`. Server captures `remoteRows` (`rev > 1`) before applying B's ops onto `[X, ...]` → `[Y, X, ...]` (`rev: 3`), and returns post-merge `favorites` + `X`'s bucket to Device B in the **same round-trip**. Device A's next pull receives `[Y, X, ...]`, `history`, and B's tracks.
- **Collection rename**: Emits atomic `delete(oldName)` + `replace(newName, ids)` so renamed collections never reappear as ghosts.
- **Initial sync / client upgrade** (`dbsync_account !== userId` or `dbsync_rev === 0`): Client peeks with `sinceRev: 0`. If `empty: true`, pushes full local library (excluding `cached`). If `rev > 0`, union-merges server entries with local library and pushes back only local-only extras.

### REQ-CS-004: Client State & Coalesced Queue (`src/modules/cloudSync.ts`)

| `localStorage` Key      | Purpose                                                               |
| :---------------------- | :-------------------------------------------------------------------- |
| `dbsync_account`        | 64-char hex hash of the active synced account                         |
| `dbsync_rev`            | Last acknowledged monotonic server `rev`                              |
| `dbsync_last_sync`      | Epoch ms of last successful sync (persisted across page reloads)      |
| `dbsync_cooldown_until` | Epoch ms quota cooldown set on HTTP `429` (15 min)                    |
| `dbsync_ops`            | Coalesced pending `{ collections?, lists?, tracks? }` (removed empty) |

- **No double-ack races**: `subtractAckedOps()` removes only the exact snapshot sent; concurrent edits made during flight stay queued.
- **Incremental IndexedDB writes**: `applyServerUpdates()` calls `putTracks()` / `deleteTracks()` instead of wiping IDB via `replaceAllTracks()`.
- **Batch-safe mutations**: `addToCollection`, `removeFromCollection`, `deleteCollection`, `renameCollection`, `createCollection`, `recordCollectionReplace`, `saveLists`, `saveAlbumToLibrary`, `removeAlbumFromLibrary`, `metadataFixer`, and dynamic playback repair enqueue coalesced ops outside loops.

### REQ-CS-005: Client Scheduling & Error Policy

| Trigger                          | Behavior                                                                           |
| :------------------------------- | :--------------------------------------------------------------------------------- |
| **App boot (`maybeBootSync`)**   | Skip if clean and `< 10 min` since `dbsync_last_sync`; else schedule after 2s      |
| **`visibilitychange` (visible)** | No duplicate `window.focus` listener. Pull if `>= 10 min` (or `>= 30s` if dirty).  |
| **Local edit (`scheduleSync`)**  | Debounce **45s** (`MAX_WAIT_MS = 3 min`); **3 min** for `history`-only edits       |
| **`online` / `pagehide`**        | Flush pending ops when online (`keepalive: true` on `pagehide` if body `<= 60 KB`) |
| **HTTP `429` (quota)**           | **Never retry**; set 15-min cooldown and `syncState = "error"`                     |
| **HTTP `502`/`503`/`504`**       | Retry up to 3× with jittered exponential backoff (`2s`, `4s`, `8s` + 0–500ms)      |
| **In-flight follow-up**          | Re-schedule only if genuinely new ops remain in `dbsync_ops` after completion      |

### REQ-CS-006: OPFS Cached Collection Isolation (was `REQ-CS-011`)

- `cached` never enters `ops.collections` and is rejected server-side if sent.
- `buildFullLocalOps()` strictly uploads tracks referenced by synced collections (never cached-only tracks).
- On remote collection updates or deletes, `applyServerUpdates()` recomputes `getReferencedTrackIds()` (which includes `library_cached`) before calling `deleteTracks()`, so another device's edit never deletes local OPFS track metadata.
- `deletedCollections` ignores `"cached"`.

---

## Verified Efficiency (from `scripts/userSync.test.ts`)

| Scenario                              | Legacy `UserSyncDO`        | CloudSync v2 (`entries`)       |
| :------------------------------------ | :------------------------- | :----------------------------- |
| Cold wake-up idle pull                | Full table scan + 3× count | **1 row read, 0 rows written** |
| Single-track edit (`favorites`+track) | 6–7 rows written           | **<= 3 rows written**          |
| Identical re-push                     | Overwrites + `touch()`     | **0 rows written**             |
| 1,000-track initial sync              | ~3,015 rows written        | **<= 18 rows written**         |
| Round-trips per sync with edits       | 2 (`POST` + `PUT`)         | **1 (`POST /api/v2/sync`)**    |

---

## Related Files

- `src/backend/UserSyncDO.ts` — Single-table bucketed DO, lazy v1 migration, legacy shim
- `src/backend/worker.ts` — `/api/v2/sync` header-auth routing, `/api/syncHash` (no external verifier)
- `src/modules/cloudSync.ts` — v2 client state machine & coalesced op queue
- `src/modules/library.ts` — Batch op recording, `history` cap, `renameCollection` fix, safe `cleanseLibraryData`
- `src/modules/trackStore.ts` — Pipelined IndexedDB transactions & `isTrackStoreInitialized()`
- `src/modules/metadataFixer.ts` — Calls `POST /api/catalog` and queues repaired tracks
- `src/features/Library/Dropdown.tsx` — `exportLibrary` (IDB tracks), `cleanLibrary` (IDB + OPFS + cursor reset), `importLibrary` (cursor reset)
- `src/features/List/Results.tsx` — `recordCollectionReplace` on drag-and-drop reorder
- `scripts/userSync.test.ts` — Metered SQLite row-count & concurrent merge tests

## Non-Goals

- Real-time sync (WebSocket)
- End-to-end encryption
