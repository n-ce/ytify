# Catalog & Discover Backend Specification

## Status Note

`CatalogDO` was **retired and deleted** in [wrangler.toml](file:///C:/Users/Animesh/Documents/ytify/wrangler.toml#L25-L27) migration `v4` (along with `ISOLATE_LATCH`, `catalogClient.ts`, and `overlayCanonical`) to stay well under Cloudflare Durable Object SQLite write quotas (100,000 writes/day).

Track metadata resolution and discovery now run across **two lightweight, zero-DO-write services**:

---

## 1. Shard-Backed Catalog Endpoint (`POST /api/catalog`)

Implemented in [getCatalog.ts](file:///C:/Users/Animesh/Documents/ytify/src/backend/getCatalog.ts) inside `src/backend/worker.ts`:

- **Source**: Fetches static JSON shards on-demand from `https://raw.githubusercontent.com/n-ce/Moods-And-Genres-Dataset/main/data` (`songs/<shard>.json`, `videos/<shard>.json`, and `albums.json`).
- **Caching**: Memoized in-memory `Map` of shard promises per Worker isolate (cleared on error so transient failures never stick).
- **Contract**:
  - `POST /api/catalog` with `{ ids: string[] }` or raw `string[]` (`405` on non-`POST`, `400` on missing/empty `ids`).
  - Returns `{ resolved: Record<string, CatalogTrack>, unresolved: string[] }`.
- **Consumer**: [metadataFixer.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/metadataFixer.ts) repairs corrupted `"Release - Topic"` / missing authors via sibling cross-reference first, then `POST /api/catalog` (only appending `" - Topic"` when `isSong === true`).
- **Invariant**: Never calls `yt.getInfo` / `yt.music.getInfo` to resolve track metadata.

---

## 2. Discover Worker (`di.scover.workers.dev`)

Separate Cloudflare Worker ([discover/src/index.ts](file:///C:/Users/Animesh/Documents/ytify/discover/src/index.ts)) backed by D1 `ytify-discover` (`DISCOVER_DB` in [discover/wrangler.toml](file:///C:/Users/Animesh/Documents/ytify/discover/wrangler.toml)). Requires `Origin: https://ytify.pp.ua` or matching `Referer`.

| Endpoint    | Method | Cache Layers                         | Purpose                                                               |
| :---------- | :----- | :----------------------------------- | :-------------------------------------------------------------------- |
| `/artist`   | `GET`  | Edge (24h) → D1 (7d) → YTM InnerTube | Artist profile, `albums`, `eps`, `featuredOn`, `relatedArtists`       |
| `/featured` | `GET`  | Edge (1h) → D1 batch → YTM (≤5/req)  | Overlap-ranked `featuredPlaylists`, `artists`, `relatedArtists`       |
| `/related`  | `GET`  | Edge (5m) → D1 graph query           | 1-hop weighted related streams (used by Discover & `/s/:id`)          |
| `/related`  | `POST` | Optional secret, 8 KB body cap       | Fire-and-forget ingest of Invidious `recommendedVideos` (no fallback) |

Client Discover ([src/modules/discover.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/discover.ts)) also fetches `https://n-ce.github.io/Moods-And-Genres-Dataset/mgr-index.json` (cached 24h in `localStorage`) and joins it locally with cached `featuredOn` playlist IDs (`discover_artist_featured_v1`) to surface sibling Moods & Genres playlists and albums client-side.

If `di.scover.workers.dev` returns non-OK (e.g., `403` from localhost during local dev), artist/featured callers fall back to `api.ytify.pp.ua` (`GET /api/artist`, `GET /api/featured`).

---

## 3. Local Dev Parity (`localAdapter.ts`)

During `vite dev`, [vite.config.ts](file:///C:/Users/Animesh/Documents/ytify/vite.config.ts) routes `/api/*` through [localAdapter.ts](file:///C:/Users/Animesh/Documents/ytify/src/backend/localAdapter.ts), which emulates `UserSyncDO` with in-memory `node:sqlite` (`waitUntil` is currently a no-op).
