# Architecture Audit & Redesign Plan: Offline Library & CloudSync

> **Status:** Implemented — Phase 0, Phase 1, and Phase 2 shipped (see [`docs/systems/cloud-sync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md) and [`docs/systems/architecture.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/architecture.md)). Phase 3 (optional shard-only track omission) remains open.  
> **Scope:** `src/modules/cloudSync.ts`, `src/modules/library.ts`, `src/modules/trackStore.ts`, `src/modules/audioCache.ts`, `src/modules/metadataFixer.ts`, `src/modules/start.ts`, `src/features/Library/Dropdown.tsx`, `src/backend/UserSyncDO.ts`, `src/backend/worker.ts`, `src/backend/sharedTracks.ts`, `src/backend/getCatalog.ts`, `src/backend/localAdapter.ts`, `wrangler.toml`  
> **Related Plans & Specs:** [`docs/plan-opfs-catalog-decoupled-cloudsync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/plan-opfs-catalog-decoupled-cloudsync.md), [`docs/systems/cloud-sync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md), [`docs/systems/library-state.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/library-state.md), [`docs/systems/offline-opfs.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/offline-opfs.md), [`docs/archive/incident-cloudflare-do-quota-postmortem.md`](file:///C:/Users/Animesh/Documents/ytify/docs/archive/incident-cloudflare-do-quota-postmortem.md)

---

## 1. Executive Summary

CloudSync **does not use `setInterval` polling**, yet it behaves like an aggressive poller and carries substantial accidental complexity (~1,600 lines across client sync, Durable Object SQLite, shared-tracks D1, and Worker glue). More importantly, the audit uncovered:

1. **Real free-quota pile-up traps** in `UserSyncDO.ts`, `worker.ts`, and `cloudSync.ts` that multiply Cloudflare SQLite `rows_written` and `rows_read`.
2. **Real data-loss and correctness bugs** in both CloudSync and the offline library (`exportLibrary()`, `cleanLibrary()`, `cleanseLibraryData()`, `renameCollection()`, `X-Shared-Tracks-Only`, `deletedTrackIds`, and stubbed `/songdata`).
3. **A crucial Cloudflare Workers Free Plan insight** that changes what the _optimal_ database design looks like:
   - On SQLite-backed Durable Objects and D1, the free tier caps are **100,000 rows written / day** and **5,000,000 rows read / day**, resetting at `00:00 UTC`. When either limit is hit, **all SQLite-backed DOs in the account fail to start until `00:00 UTC`**.
   - **Every secondary SQLite index adds +1 row written** per `INSERT`/`UPDATE`/`DELETE` modifying an indexed column. Adding indexes to the current row-per-track schema would _increase_ row-write consumption.
   - Durable Object SQLite allows up to **8 MB per string/BLOB/row**. Because a personal ytify library is only tens to low hundreds of KB, replacing 4+ normalized per-track tables with a **single index-free `entries(key, rev, data)` table** using deterministic hash buckets and a monotonic integer `rev` cuts SQLite row writes by **100×–200×**, removes the need for `deleted_tracks` / `dirtyTracks`, cuts sync round-trips in half, and makes cross-device offline edits merge without losing data.

---

## 2. Current Architecture Map (Actual Code vs. Docs)

```mermaid
flowchart TD
    subgraph Client ["Browser Client"]
        LS["localStorage: library_* arrays, library_meta, library_cached, dbsync_dirty_*, dbsync_confirmed_tracks, config, drawer"]
        IDB["IndexedDB idb_catalog: tracks store + memoryTracks Map"]
        OPFS["OPFS opus_cache: .opus audio + .thumb and .sq.thumb artwork"]
        LIB["library.ts + start.ts + metadataFixer.ts + Dropdown.tsx"]
        CS["cloudSync.ts (744 LOC)"]
    end

    subgraph Edge ["Cloudflare Worker (worker.ts)"]
        HASH["POST /api/syncHash (calls rapid-email-verifier.fly.dev)"]
        SYNCROUTE["POST/PUT /api/sync/:hash and GET/PUT /api/library/:hash"]
        BATCH["POST /api/tracks/batch (D1 TRACKS_DB)"]
        CAT["POST /api/catalog (getCatalog.ts)"]
        SONG["GET /api/songdata (stubbed to [])"]
    end

    subgraph Storage ["Persistence"]
        DO["UserSyncDO SQLite: meta, tracks, user_tracks, collections, deleted_tracks, deleted_collections"]
        D1["D1 TRACKS_DB (commented out in wrangler.toml)"]
        GH["GitHub raw Moods-And-Genres-Dataset shards"]
    end

    LIB --> LS
    LIB --> IDB
    LIB --> OPFS
    LIB -->|"dynamic import in loop"| CS
    LIB -->|"dead call"| SONG
    CS -->|"1. POST /sync then 2. PUT /sync"| SYNCROUTE
    CS -->|"hydrateMissingTracks"| BATCH
    SYNCROUTE -->|"X-Shared-Tracks-Only"| DO
    SYNCROUTE -.->|"if TRACKS_DB bound"| D1
    BATCH -.->|"if TRACKS_DB bound"| D1
    CAT -->|"in-memory promise cache"| GH
    HASH -.->|"3s external check"| Edge
```

### Notable Doc-to-Code Drift

| Document                                                                                                  | Claims                                                                                              | Actual Code                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :-------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`docs/systems/cloud-sync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md)       | `CatalogDO`, `overlayCanonical`, `ctx.waitUntil` write-through, DO `alarm()` 30d/100d cleanup       | `CatalogDO` was deleted in migration `v4` ([`wrangler.toml#L26-L27`](file:///C:/Users/Animesh/Documents/ytify/wrangler.toml#L26-L27)). `UserSyncDO.ts` has no `alarm()` and no `overlayCanonical`. `worker.ts` calls D1 `TRACKS_DB` synchronously, and `TRACKS_DB` is commented out in [`wrangler.toml#L29-L33`](file:///C:/Users/Animesh/Documents/ytify/wrangler.toml#L29-L33).                                                         |
| [`docs/systems/catalog.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/catalog.md)             | `CatalogDO` + `ISOLATE_LATCH` + `localAdapter.ts` async `ctx.waitUntil` runner                      | Replaced by [`getCatalog.ts`](file:///C:/Users/Animesh/Documents/ytify/src/backend/getCatalog.ts) fetching GitHub shards with unbounded isolate memory cache. [`localAdapter.ts#L173`](file:///C:/Users/Animesh/Documents/ytify/src/backend/localAdapter.ts#L173) uses `waitUntil: () => {}`.                                                                                                                                             |
| [`docs/systems/offline-opfs.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/offline-opfs.md)   | `config.cacheLimit` (250/500/1000/2000 MB), `library_tracks` in `localStorage`, Background Sync API | `cacheLimit` was removed from [`config.ts`](file:///C:/Users/Animesh/Documents/ytify/src/config.ts) and [`library.ts#L353-L356`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L353-L356); [`audioCache.ts#L443`](file:///C:/Users/Animesh/Documents/ytify/src/modules/audioCache.ts#L443) hardcodes count eviction (`> 100` → keep `50`). `library_tracks` moved to IndexedDB. Background Sync API is not implemented. |
| [`docs/systems/library-state.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/library-state.md) | `history` capped at 1,000, `library_tracks` in `localStorage`                                       | [`addToCollection()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L358-L395) does not cap `history`.                                                                                                                                                                                                                                                                                                                  |

---

## 3. Comprehensive Audit of Issues & Bugs

### A. Why CloudSync Feels Like It Polls Constantly

| #   | Issue                                                                                        | Location                                                                                                                                                                                             | Effect                                                                                                                                             |
| :-- | :------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Both `visibilitychange` and `window.focus` trigger `runSync()` with only a **30s** cooldown  | [`cloudSync.ts#L644-L665`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L644-L665)                                                                                              | Tab switches, alt-tabbing, and phone unlocks sync constantly (and both events fire together on tab switches).                                      |
| A2  | `lastSyncTime` is in-memory only (`let lastSyncTime = 0`)                                    | [`cloudSync.ts#L261`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L261)                                                                                                        | Every page reload resets it to `0`, forcing an immediate sync on the very first focus/visibility event.                                            |
| A3  | Playing any track for 10s calls `addToCollection("history", ...)` → `scheduleSync()` (30s)   | [`store.ts#L634-L650`](file:///C:/Users/Animesh/Documents/ytify/src/store.ts#L634-L650), [`library.ts#L385-L390`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L385-L390)         | Passive listening triggers a full `POST /sync` + `PUT /sync` 30 seconds after every song.                                                          |
| A4  | `scheduleSync()` ignores `lastSyncTime` and is never cancelled when a focus/manual sync runs | [`cloudSync.ts#L621-L628`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L621-L628)                                                                                              | Causes redundant follow-up syncs right after a sync just completed.                                                                                |
| A5  | `syncQueued` re-runs `runSync()` **5s** after finishing in `finally`                         | [`cloudSync.ts#L268-L271`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L268-L271), [`#L446-L451`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L446-L451) | Bypasses the 30s cooldown and triggers back-to-back syncs.                                                                                         |
| A6  | Redundant double-scheduling on track dirtying                                                | [`cloudSync.ts#L689-L699`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L689-L699)                                                                                              | `addDirtyTrack` / `removeDirtyTrack` call `metaUpdater("tracks")` (which calls `syncLibrary("schedule")`) and then call `scheduleSync()` directly. |

### B. Cloudflare Free-Tier Quota & Pile-Up Traps

Workers Free Plan limits for **SQLite-backed Durable Objects** and **D1** (each):

- **Rows written:** **100,000 / day** (reset `00:00 UTC`; **hard failure** prevents DOs from starting until reset)
- **Rows read:** **5,000,000 / day** (every scanned row counts, including `SELECT count(*)` and unindexed `WHERE` filters)
- **Storage:** **5 GB** total; **8 MB** max string/BLOB/row size in DO SQLite
- **Index write tax:** Every secondary index adds **+1 row written** per write modifying an indexed column
- **Alarms:** Every `setAlarm()` call counts as **1 row written**

Exact pile-up traps in the current code:

| #   | Trap                                                                             | Location                                                                                                                                                                                                       | Impact                                                                                                                                                                                                                                                               |
| :-- | :------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | `initSchema()` runs `migrateRelations()` on **every DO cold wake-up**            | [`UserSyncDO.ts#L103-L119`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L103-L119)                                                                                                      | Scans all of `tracks` + `user_tracks` (`WHERE id NOT IN (...)`) every time the DO wakes from hibernation.                                                                                                                                                            |
| B2  | `setFullSnapshot()` writes up to **3 separate SQL rows per track**               | [`UserSyncDO.ts#L227-L255`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L227-L255)                                                                                                      | Inserts into `tracks`, calls `recordRelations()` into `user_tracks`, then loops `snapshot.trackIds` doing `INSERT OR REPLACE` into `user_tracks` again. A 1,000-track full sync ≈ **3,015 rows written**. Just ~33 such syncs/day exhaust the entire 100k free tier. |
| B3  | `PUT /sync` executes row-by-row SQL loops + deletes nonexistent tombstones       | [`UserSyncDO.ts#L458-L505`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L458-L505)                                                                                                      | Every added/deleted track runs 2 separate SQL statements (`tracks`/`user_tracks` + `deleted_tracks`).                                                                                                                                                                |
| B4  | Client **retries HTTP `429` (quota exceeded)** up to 3× on both `POST` and `PUT` | [`cloudSync.ts#L293-L298`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L293-L298), [`#L414-L419`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L414-L419)           | Multiplies traffic right when the backend is already over limit.                                                                                                                                                                                                     |
| B5  | Unconditional `this.touch()` on every `PUT /sync`                                | [`UserSyncDO.ts#L565`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L565)                                                                                                                | Bumps `meta.tracks = Date.now()` even when zero tracks changed, forcing other devices to re-query track deltas.                                                                                                                                                      |
| B6  | `deletedTrackIds` **never advance `delta.meta.tracks`**                          | [`UserSyncDO.ts#L403-L412`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L403-L412)                                                                                                      | When only deletions occurred, clients keep re-fetching the same tombstones on every subsequent sync indefinitely.                                                                                                                                                    |
| B7  | `hasLibrary()` runs up to **3 `SELECT count(*)` queries** per request            | [`UserSyncDO.ts#L154-L164`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L154-L164)                                                                                                      | Full counts across `meta`, `tracks`, and `user_tracks` just to check existence.                                                                                                                                                                                      |
| B8  | Unindexed `WHERE` scans + N+1 `deleted_collections` query loop                   | [`UserSyncDO.ts#L370-L424`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L370-L424)                                                                                                      | Queries `deleted_collections` once per collection name in `clientMeta`, plus unindexed scans on `user_tracks`, `tracks`, `deleted_tracks`.                                                                                                                           |
| B9  | Double round-trip (`POST` then `PUT`) on every sync with edits                   | [`cloudSync.ts#L287-L412`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L287-L412)                                                                                                        | 2× Worker invocations and 2× DO requests per sync.                                                                                                                                                                                                                   |
| B10 | Missing `alarm()` / tombstone cleanup                                            | [`UserSyncDO.ts`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts)                                                                                                                          | `deleted_tracks` and `deleted_collections` grow forever.                                                                                                                                                                                                             |
| B11 | D1 `INSERT OR IGNORE` runs on every `PUT` with tracks (when bound)               | [`worker.ts#L288-L293`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L288-L293), [`sharedTracks.ts#L82-L100`](file:///C:/Users/Animesh/Documents/ytify/src/backend/sharedTracks.ts#L82-L100) | Evaluates up to 100 rows per push even for tracks that already exist.                                                                                                                                                                                                |

### C. Correctness & Data-Loss Bugs (Sync + Offline Library)

| #   | Bug                                                                             | Location                                                                                                                                                                                                                                                                                                                                                                                                      | Impact                                                                                                                                                                                                                                                                                                     |
| :-- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | **`exportLibrary()` omits all track metadata**                                  | [`Dropdown.tsx#L43-L55`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Dropdown.tsx#L43-L55)                                                                                                                                                                                                                                                                                                  | Loops only `lsKeys("library_")`; since `library_tracks` migrated to IndexedDB, exported JSON files have no tracks. Importing on a new device causes `cleanseLibraryData()` to drop every track ID from every collection.                                                                                   |
| C2  | **`cleanLibrary()` never clears IndexedDB**                                     | [`Dropdown.tsx#L58-L75`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Dropdown.tsx#L58-L75)                                                                                                                                                                                                                                                                                                  | Removes `localStorage` keys and calls `clearOpusCache()`, but never calls `clearTracks()`. Track metadata survives in `idb_catalog` indefinitely.                                                                                                                                                          |
| C3  | **`cleanseLibraryData()` strips `img`, `albumId`, and `albumTitle`**            | [`library.ts#L765-L777`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L765-L777)                                                                                                                                                                                                                                                                                                           | Rewrites every track to `{ id, title, duration, author, authorId, modified }`, erasing canonical song fields on every launch and triggering a full `replaceAllTracks()` IDB wipe whenever any track carried them.                                                                                          |
| C4  | **`X-Shared-Tracks-Only` drops unconfirmed tracks**                             | [`sharedTracks.ts#L32`](file:///C:/Users/Animesh/Documents/ytify/src/backend/sharedTracks.ts#L32), [`worker.ts#L297-L302`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L297-L302), [`UserSyncDO.ts#L290-L298`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L290-L298), [`#L458-L466`](file:///C:/Users/Animesh/Documents/ytify/src/backend/UserSyncDO.ts#L458-L466) | `upsertSharedTracks` slices to `MAX_INSERT_BATCH = 100`. If _any_ subset succeeds, `worker.ts` sets `X-Shared-Tracks-Only: 1` and `UserSyncDO` drops `tracks: {}` for **all** tracks in `PUT /library` (or skips writing **all** tracks in `PUT /sync`). Tracks past the 100-item cap lose their metadata. |
| C5  | **`renameCollection()` creates ghost collections in CloudSync**                 | [`library.ts#L493-L509`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L493-L509)                                                                                                                                                                                                                                                                                                           | Calls `lsRemove` + `metaUpdater(oldName, true)` + `metaUpdater(newName)`, but never calls `markCollectionDeleted(oldName)`. The old collection stays on the server and reappears on other devices.                                                                                                         |
| C6  | **Whole-collection LWW loses concurrent offline edits**                         | [`cloudSync.ts#L596`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L596)                                                                                                                                                                                                                                                                                                                 | Editing `history` or a playlist on two devices offline overwrites whichever entire array has the older wall-clock timestamp.                                                                                                                                                                               |
| C7  | **`isFullTrackSync` leaks device-local cached tracks to the server**            | [`cloudSync.ts#L491-L506`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L491-L506)                                                                                                                                                                                                                                                                                                       | Any local track absent from the server (including `cached`-only tracks) is pushed into `dirtyTracks.added` as an orphan.                                                                                                                                                                                   |
| C8  | **`cleanseLibraryData()` mutates collections without marking sync dirty**       | [`library.ts#L793-L799`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L793-L799)                                                                                                                                                                                                                                                                                                           | Drops invalid IDs silently on launch; if IDB didn't finish hydrating or tracks were stripped by C4, collections can be truncated permanently.                                                                                                                                                              |
| C9  | **`metadataFixer.ts` calls a stubbed `/songdata` endpoint & omits dirty marks** | [`metadataFixer.ts#L25-L38`](file:///C:/Users/Animesh/Documents/ytify/src/modules/metadataFixer.ts#L25-L38), [`#L115`](file:///C:/Users/Animesh/Documents/ytify/src/modules/metadataFixer.ts#L115), [`worker.ts#L445-L454`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L445-L454)                                                                                                         | `/songdata` returns `[]` while client expects `{ resolved: {} }`, making wasted network calls on startup. Local fixes call `saveTracksMap` + `syncLibrary("schedule")` without calling `addDirtyTrack()`.                                                                                                  |
| C10 | **`recordTrackPlay()` drops `img`, `albumId`, `albumTitle`**                    | [`library.ts#L281-L299`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L281-L299)                                                                                                                                                                                                                                                                                                           | Stores only the 6 minimal fields when recording a play.                                                                                                                                                                                                                                                    |
| C11 | **`history` is uncapped**                                                       | [`library.ts#L358-L395`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L358-L395)                                                                                                                                                                                                                                                                                                           | Despite `REQ-LC-001` specifying max 1,000, `history` grows without bound, inflating `localStorage` and every sync payload.                                                                                                                                                                                 |

### D. Over-Engineering, Performance & Security Smells

- **Three overlapping sync-tracking layers:** client dirty queues (`dbsync_dirty_tracks`, `dbsync_dirty_collections`, `dbsync_confirmed_tracks`), per-key wall-clock timestamps (`library_meta` vs DO `meta`), and dual track stores (`tracks` + `user_tracks` + optional D1 `tracks`).
- **Full IndexedDB rewrite on every delta:** [`applyDelta()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L525) calls `replaceAllTracks(localTracks)` even if only 1 track or 1 collection changed.
- **Sequential `await store.put()` inside IDB loops:** [`trackStore.ts#L77`](file:///C:/Users/Animesh/Documents/ytify/src/modules/trackStore.ts#L77), [`#L156`](file:///C:/Users/Animesh/Documents/ytify/src/modules/trackStore.ts#L156), [`#L179`](file:///C:/Users/Animesh/Documents/ytify/src/modules/trackStore.ts#L179), [`#L205-L207`](file:///C:/Users/Animesh/Documents/ytify/src/modules/trackStore.ts#L205-L207) await each `put` individually instead of queuing them inside one transaction and awaiting `tx.done`.
- **Dynamic import inside loops:** [`addToCollection()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L385), [`removeFromCollection()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L421), and [`deleteCollection()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L446) call `syncLibrary()` per track ID, queueing N separate `localStorage` read-modify-write cycles on bulk imports.
- **`dbsync_confirmed_tracks` in `localStorage`:** Parsed into a `Set` and re-serialized on every sync; grows monotonically with library size.
- **Wrong hydration endpoint:** [`hydrateMissingTracks()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts#L87-L118) calls `POST /tracks/batch` (commented-out D1) rather than `POST /catalog` (active GitHub shards).
- **External login dependency:** [`worker.ts#L171-L199`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L171-L199) calls `rapid-email-verifier.fly.dev` (3s timeout) on every `syncHash` login.
- **Auth hash in URL path:** [`worker.ts#L254`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L254) passes the SHA-256 credential hash in the URL path (`/sync/:userHash`), which is more exposed to logs/proxies than an `Authorization` header. `PUT /library` also performs a destructive wipe via `DELETE FROM ...`.
- **Zero automated tests for `UserSyncDO` / `cloudSync`:** `scripts/` has [`trackStore.test.ts`](file:///C:/Users/Animesh/Documents/ytify/scripts/trackStore.test.ts), [`sharedTracks.test.ts`](file:///C:/Users/Animesh/Documents/ytify/scripts/sharedTracks.test.ts), and [`durableFixture.ts`](file:///C:/Users/Animesh/Documents/ytify/scripts/durableFixture.ts), but no end-to-end sync tests.

---

## 4. Proposed Architecture: Single-Table Bucketed DO + Monotonic `rev`

### Core Design Principles

1. **Zero secondary SQLite indexes.** Every lookup is either by `PRIMARY KEY` or a tiny full scan of ≤ ~40 rows (collections + 16 track buckets + 1 `meta` row).
2. **One monotonic integer `rev` per user DO.** Eliminates wall-clock comparisons, clock-skew bugs, and `meta[key]` timestamps.
3. **One round-trip (`POST /sync`).** Client sends `{ sinceRev, ops }`, server applies ops in a single transaction, bumps `rev` only if state actually changed, and returns `{ rev, updates }`.
4. **Collections are the single source of truth for track ownership.** No `deleted_tracks` table, no `dirtyTracks.deleted` queue, no `X-Shared-Tracks-Only` header. Unreferenced tracks are garbage-collected locally _unless_ held by `library_cached` (`REQ-CS-011` holds automatically by construction).
5. **No D1 required.** Works standalone today with zero extra bindings, while remaining directly compatible with [`plan-opfs-catalog-decoupled-cloudsync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/plan-opfs-catalog-decoupled-cloudsync.md) (shard-resolved tracks can simply be omitted from `t:<bucket>` later with zero DO schema changes).

### Data Flow

```mermaid
flowchart LR
    subgraph Client ["Client (Single Sync Queue)"]
        EDIT["Library mutation (batch-aware)"]
        OPS["localStorage: dbsync_ops + dbsync_rev + dbsync_last_sync"]
        IDB["IndexedDB: incremental putTracks / deleteTracks"]
        OPFS["OPFS: library_cached (never synced)"]
    end

    subgraph Server ["UserSyncDO (Single Table, Zero Secondary Indexes)"]
        TBL["entries (key TEXT PK, rev INT, data TEXT)"]
        META["meta: schema, rev"]
        COLS["c:history, c:favorites, c:custom, l:channels, l:playlists, l:albums"]
        BKT["t:0 .. t:f (16 deterministic track buckets)"]
        TOMB["tombstones: deleted collection -> rev"]
    end

    EDIT --> OPS
    EDIT --> IDB
    OPS -->|"Single POST /sync { sinceRev, ops }"| TBL
    TBL -->|"Apply ops atomically, bump rev once if changed"| META
    TBL --> COLS
    TBL --> BKT
    TBL --> TOMB
    TBL -->|"Return { rev, updatedEntries, deletedCollections }"| IDB
    OPFS -.->|"Exempts cached IDs from local GC"| IDB
```

### Server Schema (Durable Object SQLite)

```sql
CREATE TABLE IF NOT EXISTS entries (
  key TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  data TEXT NOT NULL
);
```

**Key layout:**

- `meta` → `{"schema":2,"rev":42,"prunedAt":1767080000000}`
- `c:<name>` → `["id1","id2",...]` (`history` capped at 1,000 items → ≤ ~14 KB)
- `l:channels` / `l:playlists` / `l:albums` → `ListItem[]` headers
- `t:<0-f>` → `{ "<id>": { id, title, author, authorId, duration, img?, albumId?, albumTitle? } }` (16 deterministic buckets keyed by a fast hash of `id`, e.g. `bucket(id)`)
- `tombstones` → `{ "<collectionName>": <rev> }` (pruned lazily in-transaction once older than 30 days whenever a write occurs — **zero `setAlarm()` writes on idle accounts**)

> **Why 16 track buckets?**  
> Each bucket holds `~1/16` of a user's tracks (e.g., 1,000 tracks ÷ 16 ≈ 63 tracks ≈ ~10 KB per row — **800× under** the 8 MB row limit). Adding 1 track rewrites 1 tiny bucket row; importing 500 tracks rewrites at most 16 rows instead of 1,500+. Zero rebalancing, zero indexes.

> **Wait — what if a user wants pure-ID sync later?**  
> Any track confirmed present in the static `Moods-And-Genres-Dataset` shards can be omitted from `t:<bucket>` and hydrated on the client via `POST /catalog` (or direct GitHub shard fetch). `c:*` and `entries` require **no schema change**.

### Single-Endpoint Protocol (`POST /sync`)

```ts
type CollectionOp =
  | { kind: "upsert"; ids: string[]; prepend?: boolean } // adds or moves to head/tail
  | { kind: "remove"; ids: string[] }
  | { kind: "replace"; ids: string[] } // import / full reorder
  | { kind: "delete" };

interface SyncRequest {
  sinceRev: number; // 0 on initial sync
  ops?: {
    collections?: Record<string, CollectionOp>;
    lists?: Partial<
      Record<
        "channels" | "playlists" | "albums",
        {
          upsert?: ListItem[];
          removeIds?: string[];
        }
      >
    >;
    tracks?: Record<string, TrackItem>; // only new/edited tracks
  };
}

interface SyncResponse {
  rev: number; // server head rev after applying ops
  changed: boolean; // false if rev === sinceRev
  collections?: Record<string, string[]>;
  lists?: Partial<Record<"channels" | "playlists" | "albums", ListItem[]>>;
  tracks?: Record<string, TrackItem>;
  deletedCollections?: string[];
}
```

### How Cross-Device Seamless Merging Works

1. **Normal edit (single device or sequential edits):**
   - Device A adds track X to `favorites` and pushes `{ sinceRev: 10, ops: { collections: { favorites: { kind: "upsert", ids: ["X"], prepend: true } }, tracks: { X } } }`.
   - Server loads `c:favorites`, prepends `X`, updates bucket `t:<b(X)>`, bumps `rev` to `11`, returns `{ rev: 11, changed: false }`. (Device A already has the change.)
2. **Concurrent offline edits (two devices, zero data loss):**
   - Device A (offline from `rev: 10`) adds `X` to `favorites`; Device B (offline from `rev: 10`) adds `Y` to `favorites` and plays `Z` (updating `history`).
   - Device A syncs first → `c:favorites` becomes `[X, ...]` at `rev: 11`.
   - Device B syncs with `sinceRev: 10` → server applies Device B's `upsert [Y]` onto the _current_ `[X, ...]` → `[Y, X, ...]` at `rev: 12`, and returns `c:favorites` + `t:<b(X)>` (everything changed since `rev: 10` that Device B didn't send).
   - Device A's next passive pull (`sinceRev: 11`) receives `[Y, X, ...]`, `history`, and tracks `Y`/`Z`. **Nothing is overwritten on either device.**
3. **Collection rename (fixes ghost bug C5):**
   - `renameCollection(oldName, newName)` emits `{ [oldName]: { kind: "delete" }, [newName]: { kind: "replace", ids } }` in the same batch.
4. **Device-local OPFS `cached` safety (`REQ-CS-011`):**
   - `cached` never enters `ops.collections`.
   - When Device B receives an updated collection removing track `X`, Device B recomputes `getReferencedTrackIds()` (which includes `library_cached`) and calls `deleteTracks([unreferenced])` **only** for tracks absent from both synced collections and `library_cached`.
   - Cached-only tracks never leak to the server because `ops.tracks` is strictly populated from explicit non-`cached` mutations.
5. **Initial sync / new device (`sinceRev === 0`):**
   - If the server DO has no `meta` row, the client sends its local library as `ops` (`replace` collections + `tracks`) — one request, ~20 SQLite writes.
   - If the server DO _does_ have data (`rev > 0`), the client receives all server entries, union-merges any existing local collections/lists on the client, and pushes back only the union diff if local had extra items.
6. **Idle check (`sinceRev === serverRev`, no `ops`):**
   - Server reads **1 row** (`SELECT data FROM entries WHERE key = 'meta'`), writes **0 rows**, and returns `{"rev":42,"changed":false}` (28 bytes).

### Cloudflare Free-Tier Efficiency Comparison

| Scenario                                                              | Current `UserSyncDO`                                                                      | Naive `rev` + Secondary Indexes         | Proposed `entries` DO (Zero Indexes)                                  |
| :-------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- | :-------------------------------------- | :-------------------------------------------------------------------- |
| **Idle focus pull (no changes)**                                      | `migrateRelations()` scan (cold) + 3× `count(*)` + unindexed scans + N collection queries | Index lookups (multiple tables)         | **1 row read, 0 rows written** (~28 B)                                |
| **1 track played (`history`) & pushed**                               | 6–7 rows written (+ D1 eval)                                                              | 8–10 rows written (indexes double cost) | **2–3 rows written** (`meta`, `c:history`, optionally 1 `t:<bucket>`) |
| **Import 500-track playlist**                                         | **1,000–1,500+ rows written**                                                             | **1,500–2,000 rows written**            | **≤ 18 rows written** (`meta` + 1 collection + ≤ 16 buckets)          |
| **Initial 1,000-track full sync**                                     | **~3,015 rows written**                                                                   | **~2,000+ rows written**                | **≤ 25 rows written**                                                 |
| **Users doing 1,000-track initial sync before hitting 100k/day wall** | **~33 users / day**                                                                       | **~50 users / day**                     | **~4,000 users / day** (**>120× headroom**)                           |
| **Cold wake-up cost**                                                 | Full table scan of `tracks` + `user_tracks`                                               | Schema check                            | **1 PK read** (`meta` has `schema: 2`)                                |
| **Round-trips per sync with edits**                                   | 2 (`POST` + `PUT`)                                                                        | 1 (`POST`)                              | **1 (`POST`)**                                                        |
| **Tombstone table growth**                                            | Unbounded (no `alarm()`)                                                                  | Needs `alarm()` writes                  | Lazy in-tx prune (0 idle writes)                                      |

### Client Scheduling State Machine

| Trigger                               | Behavior                                                                                                                                                                                      |
| :------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App boot**                          | Load `dbsync_rev` and `dbsync_last_sync` from `localStorage`. If `now - lastSync > 10 min` or `hasPendingOps()`, schedule a sync after a short idle delay (e.g., 2s) so startup stays crisp.  |
| **`visibilitychange` (to `visible`)** | Drop `window.focus` listener (eliminates duplicate firing). Sync only if `now - lastSync > 10 min` (or immediately if `hasPendingOps()` and `now - lastSync > 30s`).                          |
| **Local mutation (dirty)**            | Coalesce in-memory + persist to `dbsync_ops` once per batch. Debounce **45s** (with a max-wait cap of e.g. **3 min** during rapid edits). Cancel any pending push timer whenever a sync runs. |
| **`history`-only play**               | Optionally piggyback on the next sync or longer debounce (**2–5 min**) instead of triggering a push 30s after every song.                                                                     |
| **`pagehide` / `online`**             | If `hasPendingOps()` and online, send a best-effort flush (`keepalive: true` on `fetch` for small payloads ≤ 64 KB).                                                                          |
| **Error handling**                    | **Never retry `429` (quota exceeded)** — set a cooldown (e.g. 15 min) and show error state. Retry only transient `502`/`503`/`504` up to 3× with jittered exponential backoff (2s, 4s, 8s).   |
| **Queued follow-up**                  | Only re-run after an in-flight sync finishes if **new** `pendingOps` were added during flight — and respect the minimum debounce instead of a hardcoded 5s loop.                              |

### Security & Operational Hardening

- **Header-based auth:** Accept `Authorization: Bearer <token>` (or `x-ytify-token`, already in CORS `Access-Control-Allow-Headers` at [`worker.ts#L89`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L89)) for the user hash so credentials stop leaking into URL paths/logs. Keep path fallback temporarily during client rollout.
- **Remove external email verifier:** Replace the `rapid-email-verifier.fly.dev` call in [`worker.ts#L171-L199`](file:///C:/Users/Animesh/Documents/ytify/src/backend/worker.ts#L171-L199) with local regex validation (faster, zero third-party outage risk or privacy leak).
- **Optional account expiry:** If inactive DO storage ever becomes a concern (5 GB free cap), schedule a single `setAlarm()` set 100 days out only when `meta.alarmSetAt` is older than 7 days (at most 1 row write/week per active user instead of 1 per sync).
- **Bound `getCatalog.ts` isolate cache:** Add a simple max-entry or TTL guard if shard count ever grows beyond the current ~64 shards.
- **Local dev parity:** Wire a real microtask/async `waitUntil` queue in [`localAdapter.ts`](file:///C:/Users/Animesh/Documents/ytify/src/backend/localAdapter.ts) (matching `docs/systems/catalog.md` `REQ-CAT-005`), and keep `localAdapter.ts` using the exact same `UserSyncDO` class.

---

## 5. Independent Offline Library Improvements

These improve code quality, correctness, and speed regardless of when CloudSync v2 lands:

1. **Fix `exportLibrary()`** ([`Dropdown.tsx#L43-L55`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Dropdown.tsx#L43-L55)): include `tracks: getTracksMap()` from IndexedDB in the exported JSON so backups actually contain metadata.
2. **Fix `cleanLibrary()`** ([`Dropdown.tsx#L58-L75`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Dropdown.tsx#L58-L75)): await `clearTracks()` alongside `clearOpusCache()` so IndexedDB is wiped cleanly.
3. **Preserve canonical fields in `cleanseLibraryData()` and `recordTrackPlay()`** ([`library.ts#L281-L299`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L281-L299), [`#L765-L777`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L765-L777)): retain `img`, `albumId`, and `albumTitle` when present instead of stripping them on every launch. Use incremental `putTracks` / `deleteTracks` instead of `replaceAllTracks`.
4. **Cap `history` at 1,000 items** in [`addToCollection()`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L358-L395) to honor `REQ-LC-001`.
5. **Batch `syncLibrary()` calls** outside `for` loops in `addToCollection()`, `removeFromCollection()`, and `deleteCollection()` so bulk imports perform one state update and one dynamic import instead of N.
6. **Pipeline IndexedDB writes** in [`trackStore.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/trackStore.ts): queue all `store.put(...)` / `store.delete(...)` requests synchronously in the loop and only `await tx.done` at the end.
7. **Remove or re-route dead `/songdata` calls** in [`metadataFixer.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/metadataFixer.ts): either point Step 2 at `POST /catalog` (active GitHub shards) or remove the dead network call; ensure repaired tracks are queued as dirty updates.
8. **Align `audioCache.ts` eviction with docs:** decide whether eviction is count-based (50/100 tracks, current code) or byte-budget-based (`config.cacheLimit`), and update [`docs/systems/offline-opfs.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/offline-opfs.md) to match.
9. **Sync `library_cached` protection on `cleanseLibraryData()`:** avoid truncating collections before `initTrackStore()` has resolved or during an incomplete hydration.

---

## 6. Phased Migration & Rollout Plan

### Phase 0: Immediate Fixes (Low Risk, Zero Schema Migration)

- Fix `exportLibrary()`, `cleanLibrary()`, `cleanseLibraryData()`, `recordTrackPlay()`, `renameCollection()`, `history` cap, and batched `syncLibrary()` calls.
- Fix `cloudSync.ts`:
  - Persist `lastSyncTime` in `localStorage`.
  - Remove `window.focus` duplicate; raise `visibilitychange` passive cooldown to 10 min.
  - Cancel pending `scheduleSync` timers on `runSync()`; remove duplicate `scheduleSync()` in `addDirtyTrack`/`removeDirtyTrack`.
  - Stop retrying on `429` (cooldown instead).
  - Fix `syncQueued` so it doesn't bypass cooldown.
  - Exclude `cached`-only tracks from `isFullTrackSync` uploads.
  - Replace `replaceAllTracks()` in `applyDelta()` with incremental `putTracks()` / `deleteTracks()`.
- Fix `UserSyncDO.ts` & `worker.ts`:
  - Guard `migrateRelations()` behind a `schema_migrated` flag in `meta` so it runs once ever.
  - Fix `X-Shared-Tracks-Only` so unconfirmed tracks are still persisted to DO `tracks`.
  - Fix `POST /sync` so returning `deletedTrackIds` advances `delta.meta.tracks`.
  - Only call `this.touch()` when tracks actually changed.
  - Remove `rapid-email-verifier.fly.dev` fetch from `/syncHash`.
- Fix/remove dead `/songdata` fetch in `metadataFixer.ts`.
- Add `scripts/userSync.test.ts` using [`scripts/durableFixture.ts`](file:///C:/Users/Animesh/Documents/ytify/scripts/durableFixture.ts).

### Phase 1: Single-Table Bucketed `entries` DO + `POST /api/v2/sync`

- Add the `entries(key, rev, data)` table and lazy one-time migration inside `UserSyncDO`: if `entries` is empty and legacy `meta`/`tracks`/`collections` exist, pack them into `entries` in one transaction and drop legacy tables (keeping storage compact).
- Implement `POST /api/v2/sync` with `CollectionOp` merging, 16 track buckets, `tombstones` with lazy 30-day pruning, and header-based auth.
- Add thorough tests covering:
  - Initial sync (empty server vs populated server with local union merge)
  - Concurrent offline edits to the same collection (both devices' adds preserved)
  - Collection rename & delete propagation
  - Cached-only track survival (`REQ-CS-011`)
  - Exact SQLite row-read and row-write counts (asserting ≤ 3 rows written for a single-track edit and ≤ 25 for a 1,000-track full sync)
  - Idle pull returning 1 row read / 0 rows written

### Phase 2: Simplified Client (`cloudSync.ts` Cut Roughly in Half)

- Replace `dbsync_dirty_tracks`, `dbsync_dirty_collections`, `dbsync_confirmed_tracks`, and wall-clock `library_meta` sync comparisons with `dbsync_rev`, `dbsync_last_sync`, and compact `dbsync_ops`.
- Switch client to `POST /api/v2/sync` with header auth, `keepalive` flush on `pagehide`, and separate longer debounce for `history`-only changes.
- Once old clients cycle out, remove legacy v1 `/sync` and `/library` handlers from `UserSyncDO.ts` and `sharedTracks.ts` / `TRACKS_DB` (if unused).

### Phase 3: Optional Catalog Hydration & Spec Alignment

- Optionally integrate `POST /catalog` (or direct GitHub shards from [`plan-opfs-catalog-decoupled-cloudsync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/plan-opfs-catalog-decoupled-cloudsync.md)) to omit shard-known track metadata from `t:<bucket>` and hydrate missing tracks client-side on fresh-device login.
- Update [`docs/systems/cloud-sync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md), [`docs/systems/catalog.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/catalog.md), [`docs/systems/library-state.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/library-state.md), and [`docs/systems/offline-opfs.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/offline-opfs.md) to reflect the actual implementation.

---

## 7. Open Decisions Before Implementing

1. **D1 `TRACKS_DB` fate:** Since `TRACKS_DB` is commented out in [`wrangler.toml`](file:///C:/Users/Animesh/Documents/ytify/wrangler.toml) and `getCatalog.ts` already resolves against `Moods-And-Genres-Dataset`, should `sharedTracks.ts` and `/tracks/batch` be retired in favor of `POST /catalog`, or do you still plan to bind D1?
2. **`history` sync cadence:** Should `history` edits sync on a longer debounce (e.g., 2–5 min / on `pagehide`), or even be optional to sync (since `history` is the single biggest driver of passive writes)?
3. **Cache eviction policy:** Should `audioCache.ts` stay count-based (50/100 tracks) or restore the byte-based `config.cacheLimit` setting?
4. **Rollout preference:** Ship **Phase 0** immediately first (zero protocol change), or go straight to **Phase 1 + Phase 2** (with lazy server-side migration from existing DOs)?
