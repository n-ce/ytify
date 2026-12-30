# PWA / Offline & Smart OPFS Cache Specification

## Purpose

Enable an installable, offline-capable Progressive Web App with explicit caching modes (`auto`, `on-demand`, `off`) and smart OPFS audio eviction that prioritizes what the user actually replays and saves instead of letting large podcasts or one-off listens wipe favorites.

---

## Requirements

### REQ-PW-001: Service Worker

The system emits a custom Service Worker (`sw.js`) via the `ytify-pwa` Vite plugin in [vite.config.ts](file:///C:/Users/Animesh/Documents/ytify/vite.config.ts) (no Workbox).

- **Cache name**: Content-hashed `ytify-<12-hex>` over the precached file list.
- **Precache allowlist**: `index.html`, `404.html`, `manifest.webmanifest`, `remixicon.woff2`, logo/shortcut icons, and `assets/*.{js,css,svg,woff2,webp,png}`.
- **Bypass**: Explicitly skips `/api/*`, `/ss`, `/ss/*`, range requests, and cross-origin URLs.
- **Offline fallback**: Navigation requests fall back to cached `index.html`.

### REQ-PW-002: OPFS Audio & Artwork Caching

- **API**: `navigator.storage.getDirectory()` → `opus_cache/` directory.
- **Audio**: `<id>.opus` (prioritizing `itag=251` Opus ~160 kbps, then highest-bitrate Opus, then highest-bitrate audio).
- **Artwork**: `<id>.thumb` (16:9 video) and `<id>.sq.thumb` (square `"- Topic"` song).
- **Track metadata**: Stored in IndexedDB (`idb_catalog` / `tracks` store, mirrored in `memoryTracks`), NOT `localStorage`.
- **Index**: `library_cached` in `localStorage` tracks presence and doubles as LRU tie-breaker order.
- **Single-item cap**: `MAX_CACHE_ITEM_BYTES = 15 MB` — enforced pre-flight via `bestStream.clen`, HTTP `Content-Length`, and a streaming byte guard that aborts and deletes partial writes.
- **Total budget**: `CACHE_BUDGET_BYTES = 500 MB` with 15% hysteresis (evicts down to `425 MB`).

### REQ-PW-003: Smart Eviction Retention Scoring

When `totalBytes > 500 MB`, [audioCache.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/audioCache.ts) ranks cached tracks via pure `computeRetentionScore()` and evicts the **lowest score first** (breaking ties by least-recently-used position in `library_cached`) until `totalBytes <= 425 MB`:

- **Collection affinity (strongest signal)**:
  - `favorites`: `+10`
  - `liked`: `+6`
  - `listenLater`: `+4`
  - Custom collections (excluding `history` and `cached`): `+6`, plus `+2` per additional custom collection (capped at `+10`)
- **Device-local play frequency (`playCount` on `TrackItem`, incremented by `recordTrackPlay()`)**:
  - `3 * Math.log2(1 + playCount)` (e.g. 1 play = `+3.0`, 7 plays = `+9.0`, 15 plays = `+12.0`, 31 plays = `+15.0`)
- **Recency (`lastPlayed` / `modified`)**:
  - Exponential decay with a 14-day half-life: `6 * 0.5^(ageDays / 14)`
- **Size efficiency penalty**:
  - `-(sizeBytes / 5 MB)` (`-0.2` per MB) so bloated files must earn their spot over compact tracks

`playCount` and `lastPlayed` are strictly **device-local**: preserved by `cleanseLibraryData()` and remote CloudSync merges (`applyServerUpdates()`), and omitted from CloudSync uploads (`sanitizeTrack()`) so passive plays never burn DO write quota.

### REQ-CCH-001: Cache Modes (`config.cachingMode`)

- **`auto` (default)**: Caches a track to OPFS when playback finishes (`cacheTrackOnFinished()`).
- **`on-demand`**: Playback never caches; the user explicitly adds tracks to `Cached`.
- **`off`**: OPFS is cleared, `library_cached` is removed, and offline lookups are skipped.

### REQ-CCH-002: Device-Local Isolation

- `library_cached` never syncs to CloudSync v2 (`c:cached` is also rejected server-side).
- `getReferencedTrackIds()` folds `library_cached` in so editing or syncing other collections never deletes cached track metadata.
- Export and import skip `library_cached`; `cleanLibrary()` wipes `localStorage`, IndexedDB (`clearTracks()`), and OPFS (`clearOpusCache()`).

### REQ-CCH-003: Startup Reconciliation

- `getCachedTrackIds()` runs fire-and-forget strictly **after** `cleanseLibraryData()`.
- `library_cached` is authoritative: entries missing `.opus` are dropped, and orphan files (excluding `inFlight` writes) are deleted.

---

## Status

| Criterion                                                | Status                                                                  |
| :------------------------------------------------------- | :---------------------------------------------------------------------- |
| Custom `sw.js` precaches shell & static assets           | ✅                                                                      |
| OPFS caches `.opus` + variant-aware `.thumb`/`.sq.thumb` | ✅                                                                      |
| `15 MB` single-item cap (pre-flight + streaming abort)   | ✅                                                                      |
| `500 MB` budget / `425 MB` hysteresis smart eviction     | ✅                                                                      |
| Device-local `playCount` & `lastPlayed` tracking         | ✅                                                                      |
| Collection affinity scoring + unit tests                 | ✅                                                                      |
| IndexedDB `idb_catalog` track store                      | ✅                                                                      |
| Background Sync API                                      | ⬜ (not implemented; CloudSync v2 uses `online` + `pagehide` keepalive) |
| Configurable UI byte-limit selector                      | ⬜ (fixed 500 MB budget / 15 MB item cap)                               |

## Related Files

- `src/modules/audioCache.ts` — OPFS I/O, `MAX_CACHE_ITEM_BYTES`, `CACHE_BUDGET_BYTES`, `computeRetentionScore()`, reconciliation, `streamCache`
- `src/modules/trackStore.ts` — IndexedDB `idb_catalog` mirror
- `src/modules/library.ts` — `recordTrackPlay()` (`playCount`/`lastPlayed`), `setCachingMode()`, `cleanseLibraryData()`
- `src/modules/cloudSync.ts` — Preserves local `playCount`/`lastPlayed` across remote merges
- `scripts/audioCache.test.ts` — Unit tests for `computeRetentionScore()`
