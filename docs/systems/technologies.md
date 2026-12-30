# Technology Inventory

Living inventory of the runtimes, frameworks, platform APIs, services, and formats used by ytify. Update this file when a dependency, hosting component, or integration is added or removed.

Last reviewed: 2026-12-31

## Runtime and Language

| Technology                               | Role                                                                   | Where                                                     |
| :--------------------------------------- | :--------------------------------------------------------------------- | :-------------------------------------------------------- |
| TypeScript 7 (strict, ESNext)            | Primary language for client, backend, edge functions, and scripts      | `src/`, `netlify/`, `discover/`, `scripts/`               |
| ECMAScript modules                       | Module format throughout                                               | `package.json`, all source                                |
| SolidJS 2.0 (`solid-js`, `@solidjs/web`) | Reactive UI framework and fine-grained stores (`createStore`)          | `src/components/`, `src/features/`, `src/store.ts`        |
| HTML5 + modern CSS                       | Application shell, nesting, custom properties                          | `index.html`, `src/styles/`                               |
| Bun 1.5                                  | Script runner, test runner, formatter, linter (`oxlint`), build runner | `package.json`, `oxlint.config.ts`                        |
| Node-compatible `node:sqlite`            | Local Durable Object SQLite emulation and metered unit tests           | `src/backend/localAdapter.ts`, `scripts/userSync.test.ts` |
| `idb` 8                                  | Thin Promise wrapper over IndexedDB                                    | `src/modules/trackStore.ts`                               |

## Frontend Tooling & Assets

- **Vite 8** + `@solidjs/vite-plugin` 3 + `autoprefixer`
- **Custom Service Worker (`sw.js`)** emitted by the `ytify-pwa` plugin in `vite.config.ts` (content-hashed cache name, strict precache allowlist; **no Workbox**)
- **RemixIcon** subsetted WOFF2 via `subset-font` (`scripts/generate-icons.ts`)
- **Native HTML5 Drag + Touch events** (`src/modules/sortable.tsx`)
- Zero UI/CSS/utility/animation libraries (no Tailwind, lodash, framer)

## Local-First Storage & Browser APIs

| Technology                              | Role                                                                                     | Where                                                                         |
| :-------------------------------------- | :--------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `localStorage`                          | Config, drawer, collection ID arrays, list headers, sync cursor/ops, stream & MGR caches | `src/config.ts`, `library.ts`, `cloudSync.ts`, `audioCache.ts`, `discover.ts` |
| IndexedDB (`idb_catalog`)               | Canonical track metadata + device-local `playCount` / `lastPlayed`                       | `src/modules/trackStore.ts`                                                   |
| OPFS (`opus_cache/`)                    | `.opus` audio + `.thumb`/`.sq.thumb` artwork with smart 500 MB retention                 | `src/modules/audioCache.ts`                                                   |
| `sessionStorage`                        | Shared `featured_artists` cache                                                          | `src/features/Discover/Featured.tsx`, `ArtistCarousel.tsx`                    |
| Cache API (custom `sw.js`)              | Precached shell and static assets                                                        | `vite.config.ts` (`ytify-pwa`)                                                |
| Web Crypto / Fetch / `keepalive`        | SHA-256 auth hash, abortable requests, `pagehide` sync flush                             | `cloudSync.ts`, `worker.ts`, `community.ts`                                   |
| Media Session / Canvas / Observers      | Lock-screen controls, artwork theme extraction, list pagination                          | `mediaSession.ts`, `extractColorFromImage.ts`, `library.ts`                   |
| Page Visibility / `online` / `pagehide` | CloudSync v2 lifecycle triggers                                                          | `src/modules/cloudSync.ts`                                                    |

## Backend: Cloudflare

| Service / Binding                         | Role                                                               | Where                                             |
| :---------------------------------------- | :----------------------------------------------------------------- | :------------------------------------------------ |
| API Worker (`api.ytify.pp.ua`)            | CloudSync v2, shard catalog, InnerTube browse, subfeed, similar    | `src/backend/worker.ts`, `wrangler.toml`          |
| `UserSyncDO` (SQLite)                     | Single-table index-free `entries(key, rev, data)` with 16 buckets  | `src/backend/UserSyncDO.ts`                       |
| Discover Worker (`di.scover.workers.dev`) | Artist cache, overlap-ranked featured playlists, related graph     | `discover/src/index.ts`, `discover/wrangler.toml` |
| D1 `ytify-discover` (`DISCOVER_DB`)       | Persistent artist cache (7d) & weighted related-video edges        | `discover/src/db.ts`                              |
| Workers Cache API                         | Edge caching for public GET catalog/browse/featured/related routes | `worker.ts`, `discover/src/index.ts`              |

(`CatalogDO` and `StreamGateDO` were deleted in migrations `v3`/`v4`.)

## Backend: Netlify

| Service                                   | Role                                                                      | Where                                                |
| :---------------------------------------- | :------------------------------------------------------------------------ | :--------------------------------------------------- |
| Static hosting                            | Serves built PWA (`dist/`)                                                | Netlify                                              |
| Edge Function `/api/community`            | Community Listening `streams-v3`, `s:<id>`, `credits-v1`, HMAC vouchers   | `netlify/edge-functions/community.ts`                |
| Edge Function `/s/:id`                    | Credit-gated RapidAPI fallback + fail-open `di.scover/related` enrichment | `netlify/edge-functions/stream.ts`                   |
| Edge Function `/ss`, `/ss/:id`            | Immutable shared collection JSON                                          | `netlify/edge-functions/static.ts`                   |
| Edge Function `/search-albums`            | Production YTM album search                                               | `netlify/edge-functions/search-albums.ts`            |
| Edge Function `/music-search-suggestions` | Production YTM autocomplete                                               | `netlify/edge-functions/music-search-suggestions.ts` |
| Scheduled Function (monthly)              | Deletes shared collections older than 100 days                            | `netlify/functions/cleanupSharedCollections.ts`      |
| Netlify Blobs                             | `community-listening`, `rapidapi`, `static` stores                        | Edge & scheduled functions                           |

## External Services

- **GitHub / GitHub Pages (`Moods-And-Genres-Dataset`)**: `mgr-index.json` (client Discover) and `songs/`/`videos/`/`albums.json` shards (`POST /api/catalog`).
- **Public Invidious pools**: Search, suggestions, stream data, radio mixes.
- **YouTube / YTM InnerTube**: `youtubei.js` 18.3.0 and direct `WEB_REMIX` fetches on Netlify Edge.
- **RapidAPI `yt-api.p.rapidapi.com`**: Credit-gated last-resort stream fallback.
- **JioSaavn proxy (`fast-saavn-nine.vercel.app`) + `aac.saavncdn.com`**: Optional alternate song audio.
- **SponsorBlock (`sponsor.ajay.app`)**: Segment skipping (non-music only).
- **LRCLIB (`lrclib.net`) & KaraLyr (`karalyr.com`)**: Synced lyrics.
- **ListenBrainz**: Similar tracks (`/api/similar`).
- **Piped API**: SongShift import metadata lookup.
- **wsrv.nl + `i.ytimg.com` / `yt3` / `lh3.googleusercontent.com`**: Artwork proxy & CDN.
- **Optional user Navidrome (OpenSubsonic)**: Namespaced `nd:` playback.

## Related Documentation

- `docs/systems/architecture.md` — full topology and connection matrix
- `docs/systems/cloud-sync.md` — CloudSync v2 protocol and quota design
- `docs/systems/offline-opfs.md` — smart OPFS caching & custom `sw.js`
- `docs/systems/community.md` — Community Listening `streams-v3` & credits
- `docs/systems/streaming.md` — failover chain & `/s/:id`
- `docs/systems/library-state.md` — library collections & IndexedDB
- `docs/systems/catalog.md` — shard catalog & Discover Worker
