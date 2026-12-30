# ytify Modern System Architecture (Full Connection Map)

> **Status:** Living reference (grounded in actual codebase & uncommitted working tree, 2026-12-31)  
> **Scope:** Every runtime, storage tier, edge function, Worker, Durable Object, D1 database, Blob store, external API, and data flow in ytify — what goes where, from where, to where, and under what contract.

---

## 1. High-Level System Topology

ytify is a **local-first, multi-edge PWA** spanning **five execution surfaces**:

1. **Browser Client** (`src/`, SolidJS 2.0 + Vite 8 + custom `sw.js` + OPFS + IndexedDB + `localStorage`)
2. **Netlify Edge & Hosting** (`dist/`, `netlify/edge-functions/`, `netlify/functions/`, Netlify Blobs)
3. **Cloudflare API Worker** (`src/backend/worker.ts` + `UserSyncDO` SQLite)
4. **Cloudflare Discover Worker** (`discover/src/index.ts` + D1 `ytify-discover`) — separate nested Worker repo (`di.scover.workers.dev`)
5. **Static Datasets & Third-Party APIs** (GitHub / GitHub Pages `Moods-And-Genres-Dataset`, Invidious instances, YouTube / YTM InnerTube, RapidAPI, JioSaavn, LRCLIB / KaraLyr, SponsorBlock, ListenBrainz, Piped, wsrv.nl, optional user Navidrome)

```mermaid
flowchart TB
    subgraph Browser ["Browser Client (PWA: ytify.pp.ua)"]
        UI["SolidJS Views\n(Search, Discover, Library, List, Queue, Player, Navidrome, Settings)"]
        SW["Custom Service Worker (sw.js)\nCache-first app shell & static assets"]
        MEM["In-Memory Maps\nmemoryTracks, communityIndex, lyricsCache, thumbObjectUrls"]
        LS["localStorage\nconfig, drawer, library_*, dbsync_*,\nstreamData_*, mgr_index_cache_v1, discover_artist_featured_v1"]
        IDB["IndexedDB (idb_catalog)\ntracks object store"]
        OPFS["OPFS (opus_cache/)\n.opus audio, .thumb (16:9), .sq.thumb (1:1)"]
    end

    subgraph Netlify ["Netlify Edge & Blobs (same-origin ytify.pp.ua)"]
        NE_COMM["Edge: /api/community\n(community.ts)"]
        NE_STRM["Edge: /s/:id\n(stream.ts)"]
        NE_SS["Edge: /ss, /ss/:id\n(static.ts)"]
        NE_ALB["Edge: /search-albums\n(search-albums.ts)"]
        NE_MSUG["Edge: /music-search-suggestions\n(music-search-suggestions.ts)"]
        NF_CLEAN["Scheduled Fn (monthly)\ncleanupSharedCollections.ts"]
        NB_COMM[("Blobs: community-listening\nstreams-v3, s:<id>, credits-v1")]
        NB_RAPI[("Blobs: rapidapi\ndata (key quotas)")]
        NB_STAT[("Blobs: static\nshared collection JSON")]
    end

    subgraph CF_API ["Cloudflare API Worker (api.ytify.pp.ua)"]
        W_API["worker.ts\n/api/syncHash, /api/v2/sync, /api/sync/:h, /api/library/:h,\n/api/catalog, /api/album, /api/artist, /api/channel,\n/api/playlist, /api/featured, /api/subfeed, /api/similar,\n/api/search, /api/search-suggestions"]
        DO_SYNC[("UserSyncDO SQLite\nSingle table: entries(key, rev, data)")]
    end

    subgraph CF_DISC ["Cloudflare Discover Worker (di.scover.workers.dev)"]
        W_DISC["discover/src/index.ts\nGET /artist, GET /featured, GET/POST /related"]
        D1_DISC[("D1: ytify-discover\nartists, related edges, track meta")]
    end

    subgraph External ["Static Datasets & External Services"]
        GH_MGR["GitHub Pages / Raw\nMoods-And-Genres-Dataset\n(mgr-index.json, data/songs|videos/*.json, albums.json)"]
        IV["Public Invidious Pools\n(search, suggestions, stream data, radio)"]
        YT["YouTube / YTM InnerTube\n(youtubei.js + WEB_REMIX fetch)"]
        RAPI["RapidAPI yt-api\n(/dl fallback)"]
        SAAVN["fast-saavn-nine.vercel.app\n+ aac.saavncdn.com"]
        SB["SponsorBlock API\n(sponsor.ajay.app)"]
        LRC["LRCLIB & KaraLyr APIs"]
        LB["ListenBrainz API"]
        PIPED["Piped API\n(SongShift lookup)"]
        WSRV["wsrv.nl + i.ytimg.com\n(artwork proxy & CDN)"]
        ND["User Navidrome Server\n(OpenSubsonic, optional)"]
    end

    %% Client internal
    UI <--> MEM
    UI <--> LS
    UI <--> IDB
    UI <--> OPFS
    UI <--> SW

    %% Client <-> Netlify
    UI <-->|"GET/POST /api/community\nX-Community-Token"| NE_COMM
    UI -->|"GET /s/:id (JSON)\nX-Community-Token"| NE_STRM
    UI <-->|"POST /ss, GET /ss/:id"| NE_SS
    UI -->|"GET /search-albums"| NE_ALB
    UI -->|"GET /music-search-suggestions"| NE_MSUG
    NE_COMM <--> NB_COMM
    NE_STRM <--> NB_RAPI
    NE_STRM <--> NB_COMM
    NE_STRM -->|"fail-open related edges"| W_DISC
    NE_SS <--> NB_STAT
    NF_CLEAN --> NB_STAT

    %% Client <-> CF API Worker
    UI <-->|"POST /api/syncHash\nPOST /api/v2/sync (Bearer hash)"| W_API
    UI -->|"POST /api/catalog\nGET /album,/playlist,/channel,/subfeed,/similar,/featured,/artist fallback"| W_API
    W_API <--> DO_SYNC
    W_API --> GH_MGR
    W_API --> YT
    W_API --> LB

    %% Client <-> CF Discover Worker
    UI <-->|"GET /artist, GET /featured\nPOST/GET /related"| W_DISC
    W_DISC <--> D1_DISC
    W_DISC --> YT

    %% Client <-> External directly
    UI -->|"GET mgr-index.json (24h cache)"| GH_MGR
    UI <-->|"search, suggestions, streams, mixes"| IV
    UI --> RAPI
    NE_STRM --> RAPI
    NE_ALB --> YT
    NE_MSUG --> YT
    UI --> SAAVN
    UI --> SB
    UI --> LRC
    UI --> PIPED
    UI --> WSRV
    UI <-->|"optional"| ND
```

> **Note on `api.ytify.pp.ua` vs Local Dev:** In local dev (`vite dev`), `vite.config.ts` registers `apiMiddleware` which routes `/api/*` and known endpoints to `src/backend/localAdapter.ts` (wrapping `worker.ts` + in-memory `node:sqlite` `UserSyncDO`). Netlify Edge Functions do **not** run inside `vite dev`. Notice also `discover/src/index.ts` enforces `Origin === "https://ytify.pp.ua"`, so local dev artist/featured requests fall back cleanly from `di.scover.workers.dev` to `${store.api}`.

---

## 2. Client Storage Map (What Lives Where)

### 2.1 `localStorage`

| Key / Prefix                             | Owner                       | Shape / Purpose                                                                        | Syncs to CloudSync?             |
| :--------------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------- | :------------------------------ |
| `config`                                 | `src/config.ts`             | App preferences (`dbsync`, `cachingMode`, `librarySections`, `invidiousInstance`, etc) | Never                           |
| `drawer`                                 | `src/config.ts`             | Transitory UI state (`recentSearches`, `lastMainFeature`, `lastList`)                  | Never                           |
| `library_history`                        | `src/modules/library.ts`    | `string[]` (track IDs, prepended, capped at **1,000**)                                 | Yes (`c:history`)               |
| `library_favorites`                      | `src/modules/library.ts`    | `string[]` (track IDs, prepended)                                                      | Yes (`c:favorites`)             |
| `library_liked`                          | `src/modules/library.ts`    | `string[]` (track IDs, prepended)                                                      | Yes (`c:liked`)                 |
| `library_listenLater`                    | `src/modules/library.ts`    | `string[]` (track IDs, appended)                                                       | Yes (`c:listenLater`)           |
| `library_<custom>`                       | `src/modules/library.ts`    | `string[]` (user-created collections)                                                  | Yes (`c:<custom>`)              |
| `library_channels`                       | `src/modules/library.ts`    | `Channel[]` headers (`id`, `name`, `img`)                                              | Yes (`l:channels`)              |
| `library_playlists`                      | `src/modules/library.ts`    | `Playlist[]` headers (`id`, `name`, `img`, `author?`)                                  | Yes (`l:playlists`)             |
| `library_albums`                         | `src/modules/library.ts`    | `Album[]` headers (`id`, `name`, `img`, `author`)                                      | Yes (`l:albums`)                |
| `library_meta`                           | `src/modules/library.ts`    | Local UI sort timestamps (`modified` desc). No longer used for sync conflict math!     | Never (v2 uses monotonic `rev`) |
| `library_cached`                         | `src/modules/audioCache.ts` | `string[]` LRU order of OPFS-cached audio IDs                                          | **Never** (`REQ-CS-011`)        |
| `dbsync_account`                         | `src/modules/cloudSync.ts`  | 64-char hex SHA-256 account identifier                                                 | Local sync state                |
| `dbsync_rev`                             | `src/modules/cloudSync.ts`  | Last acknowledged monotonic server `rev` integer                                       | Local sync state                |
| `dbsync_last_sync`                       | `src/modules/cloudSync.ts`  | Epoch ms of last successful sync (persists cooldown across reloads)                    | Local sync state                |
| `dbsync_cooldown_until`                  | `src/modules/cloudSync.ts`  | Epoch ms quota cooldown set on HTTP `429` (15 min)                                     | Local sync state                |
| `dbsync_ops`                             | `src/modules/cloudSync.ts`  | Compact coalesced offline mutations `{ collections?, lists?, tracks? }`                | Pending upload                  |
| `streamData_<id>`                        | `src/modules/audioCache.ts` | Cached Invidious stream payload + expiry timestamp                                     | Never                           |
| `mgr_index_cache_v1`                     | `src/modules/discover.ts`   | Cached `mgr-index.json` (24h TTL)                                                      | Never                           |
| `discover_artist_featured_v1`            | `src/modules/discover.ts`   | Artist ID → top 10 `featuredOn` playlists (max 60 artists)                             | Never                           |
| `community_token`                        | `src/modules/community.ts`  | Random 48-hex contributor token (hashed to SHA-256 on edge; never sent to Invidious)   | Never                           |
| Saved progress keys (`getSavedProgress`) | `src/utils.ts`              | Per-video resume timestamp (7-day TTL)                                                 | Never                           |

> Legacy keys auto-removed after v2 sync completes: `dbsync_dirty_tracks`, `dbsync_dirty_collections`, `dbsync_confirmed_tracks`, `library_tracks` (migrated to IndexedDB), `library_frequently_played`, `drawer.libraryPlays`, `drawer.discovery`.

### 2.2 IndexedDB (`idb_catalog`, version 1)

| Object Store | Key Path | Owner                       | Contents                                                                                                                                                                                                                                                                                                                            |
| :----------- | :------- | :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracks`     | `id`     | `src/modules/trackStore.ts` | Canonicalized `TrackItem` objects (`id`, `title`, `author`, `authorId`, `duration`, `modified`, optional `img`, `albumId`, `albumTitle`) plus device-local `playCount` and `lastPlayed` (omitted from CloudSync uploads, preserved across remote merges). Mirrored synchronously in `memoryTracks` `Map` for O(1) Frame-1 UI reads. |

### 2.3 Origin Private File System (OPFS `opus_cache/`)

| File Pattern    | Owner                       | Contents                                                       |
| :-------------- | :-------------------------- | :------------------------------------------------------------- |
| `<id>.opus`     | `src/modules/audioCache.ts` | Highest-quality Opus (or best audio) blob for offline playback |
| `<id>.thumb`    | `src/modules/audioCache.ts` | 16:9 artwork blob for video items                              |
| `<id>.sq.thumb` | `src/modules/audioCache.ts` | Square artwork blob for `"- Topic"` song items                 |

Single-item cap is **15 MB** (`MAX_CACHE_ITEM_BYTES`, enforced via `clen`, `Content-Length`, and a streaming byte abort). Total cache budget is **500 MB** (`CACHE_BUDGET_BYTES`) with 15% hysteresis (evicts down to **425 MB**) using smart retention scoring (`computeRetentionScore()`: collection affinity + `log2` `playCount` + 14-day recency decay − size penalty, LRU tie-break). Startup reconciliation (`getCachedTrackIds()`) runs after `cleanseLibraryData()` and removes any orphan `.opus` / `.thumb` files not vouched for by `library_cached`.

### 2.4 Service Worker & `sessionStorage`

- **Service Worker (`sw.js`)**: Generated by `vite.config.ts` (`ytify-pwa` plugin — custom SW, **not** Workbox). Precaches allowlisted shell/icon/font files and `assets/*.{js,css,svg,woff2,webp,png}`. Explicitly bypasses `/api/*`, `/ss`, `/ss/*`, range requests, and cross-origin URLs.
- **`sessionStorage`**: Stores `featured_artists` cache (shared between Discover `Featured` and Favorites `ArtistCarousel`) and transient session state.
- **In-Memory Caches**: `memoryTracks` (`trackStore.ts`), `communityIndex` + `submittedIds` (`community.ts`), `submittedRelatedIds` (`discover.ts`), `thumbnailObjectUrls` + `inFlight` (`audioCache.ts`), `lyricsCache` (`Lyrics.tsx`).

---

## 3. Server-Side Storage Map

| Platform      | Store / Binding                                | Schema / Keys                                                                                                   | Retention / Quota Notes                                                                                                                                                   |
| :------------ | :--------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CF DO SQLite  | `USER_SYNC_DO` (`UserSyncDO`)                  | Single table `entries(key TEXT PK, rev INT, data TEXT)`: `meta`, `c:<name>`, `l:<key>`, `t:<0-f>`, `tombstones` | Zero secondary indexes. 16 track buckets. Tombstones pruned lazily (>30d); unreferenced tracks GC'd lazily (>7d & excess >100). Free tier: 100k writes/day, 5M reads/day. |
| CF D1         | `DISCOVER_DB` (`ytify-discover`)               | Artist cache (7d freshness), related-video weighted graph edges, track metadata                                 | Separate `di` Worker (`discover/wrangler.toml`)                                                                                                                           |
| Netlify Blobs | `community-listening` (`eventual` consistency) | `streams-v3` (metadata index), `s:<id>` (diff-compressed stub + proxy + meta), `credits-v1` (hash→credits)      | Expired streams pruned on write; auto-migrates `streams-v2` / `streams-v1` once                                                                                           |
| Netlify Blobs | `rapidapi`                                     | `data` (`{ keys: [{ remaining, resetsat }] }`)                                                                  | Quota rotation for `/s/:id` RapidAPI fallback                                                                                                                             |
| Netlify Blobs | `static`                                       | `<timestamp>` → immutable shared collection JSON                                                                | Cleaned monthly by `cleanupSharedCollections.ts` (>100 days old)                                                                                                          |

---

## 4. Complete Endpoint & Connection Matrix

### 4.1 Cloudflare API Worker (`api.ytify.pp.ua` / `src/backend/worker.ts`)

| Route                                                      | Method         | Auth / Origin Check                                 | Upstream / Store                                                                  | Purpose                                                                       |
| :--------------------------------------------------------- | :------------- | :-------------------------------------------------- | :-------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `/api/syncHash` (alias `/hash`)                            | `POST`         | CORS allowlist                                      | Local regex + Web Crypto SHA-256                                                  | Computes `SHA-256(lower(email)\|password)`. No external verifier calls.       |
| `/api/v2/sync`                                             | `POST`         | `Authorization: Bearer <64-hex>` or `x-ytify-token` | `UserSyncDO` (`entries`)                                                          | Primary single-round-trip CloudSync v2 (`{ sinceRev, ops }` → `{ rev, ... }`) |
| `/api/sync/:hash` (legacy)                                 | `GET/POST/PUT` | Path hash                                           | `UserSyncDO` (`entries` v1 shim)                                                  | Backwards-compatible shim for un-refreshed cached PWAs                        |
| `/api/library/:hash` (legacy)                              | `GET/PUT`      | Path hash                                           | `UserSyncDO` (`entries` v1 shim)                                                  | Backwards-compatible full library shim                                        |
| `/api/catalog`                                             | `POST`         | CORS allowlist                                      | GitHub raw `Moods-And-Genres-Dataset` shards (`songs/`, `videos/`, `albums.json`) | Resolves track metadata in memory-cached shards (used by `metadataFixer.ts`)  |
| `/api/album?id=`                                           | `GET`          | CORS + CF Edge Cache (24h)                          | `youtubei.js`                                                                     | Album details & song list                                                     |
| `/api/artist?id=`                                          | `GET`          | CORS + CF Edge Cache (24h)                          | `youtubei.js`                                                                     | Artist fallback when `di.scover.workers.dev/artist` fails                     |
| `/api/channel?id=`                                         | `GET`          | CORS + CF Edge Cache (24h)                          | `youtubei.js`                                                                     | Channel videos & metadata                                                     |
| `/api/playlist?id=&all=`                                   | `GET`          | CORS + CF Edge Cache (24h)                          | `youtubei.js`                                                                     | Playlist items (with optional continuation)                                   |
| `/api/featured?artistIds=&limit=`                          | `GET`          | CORS + CF Edge Cache (1h)                           | `youtubei.js` (`getArtist`)                                                       | Fallback when `di.scover.workers.dev/featured` fails                          |
| `/api/subfeed?id=`                                         | `GET`          | CORS + CF Edge Cache (24h)                          | YouTube RSS/InnerTube                                                             | Subscription feed videos                                                      |
| `/api/similar?title=&artist=`                              | `GET`          | CORS + CF Edge Cache (24h)                          | ListenBrainz API                                                                  | Similar track suggestions                                                     |
| `/api/search?q=&f=album`                                   | `GET`          | Origin/Referer allowlist + Edge Cache (1h)          | `youtubei.js`                                                                     | Album-only search (`f !== "album"` returns `[]`)                              |
| `/api/search-albums?q=`                                    | `GET`          | Origin/Referer allowlist + Edge Cache (1h)          | `youtubei.js`                                                                     | Album search (local dev parity with Netlify Edge)                             |
| `/api/search-suggestions`, `/api/music-search-suggestions` | `GET`          | Origin/Referer allowlist + Edge Cache (1h)          | Invidious / `music.youtube.com`                                                   | Local dev parity with Netlify Edge                                            |
| `/api/songdata`                                            | `GET`          | CORS                                                | Stub (`[]`)                                                                       | Retired; `metadataFixer.ts` now calls `POST /api/catalog`                     |

### 4.2 Cloudflare Discover Worker (`di.scover.workers.dev` / `discover/src/index.ts`)

Requires `Origin: https://ytify.pp.ua` or `Referer: https://ytify.pp.ua/...`.

| Route         | Method | Cache Layers                                 | Upstream / Store | Purpose                                                                          |
| :------------ | :----- | :------------------------------------------- | :--------------- | :------------------------------------------------------------------------------- |
| `/artist?id=` | `GET`  | CF Edge Cache (24h) → D1 (7d) → YTM          | `ytify-discover` | Artist details, `albums`, `eps`, `featuredOn`, `relatedArtists`                  |
| `/featured`   | `GET`  | CF Edge Cache (1h) → D1 batch → YTM (≤5/req) | `ytify-discover` | Overlap-ranked `featuredPlaylists`, `artists`, `relatedArtists`                  |
| `/related`    | `GET`  | CF Edge Cache (5m) → D1 graph query          | `ytify-discover` | 1-hop weighted related stream recommendations (used by Discover & `/s/:id`)      |
| `/related`    | `POST` | Optional `x-discover-secret`, 8 KB cap       | `ytify-discover` | Fire-and-forget ingest of Invidious `recommendedVideos` edges (no fallback echo) |

### 4.3 Netlify Edge & Scheduled Functions (Same-Origin `ytify.pp.ua`)

| Route                       | Method     | Auth / Cache                                                                                                                                                  | Store / Upstream                                                                      | Purpose                                                                                                 |
| :-------------------------- | :--------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------ |
| `/api/community`            | `GET`      | Optional `X-Community-Token` (48-hex); public cache when no token                                                                                             | `community-listening` (`streams-v3` or `s:<id>`)                                      | Lists active community streams + contributor credits/HMAC voucher, or fetches single stream stub        |
| `/api/community`            | `POST`     | Validates 11-char ID, allowlisted HTTPS proxy host, `googlevideo.com` or proxy base, future expiry ≤6h, ≥1 audio format; refuses overwrite of active `s:<id>` | `community-listening`                                                                 | Stores diff-compressed `s:<id>` + metadata (`streams-v3`), awards `+1` credit                           |
| `/s/:id`                    | `GET`      | Non-JSON → redirect `/?s=<id>`; JSON requires valid `X-Community-Token` with credits > 0                                                                      | `rapidapi` + `community-listening` + RapidAPI `/dl` + `di.scover.workers.dev/related` | Last-resort stream fallback; decrements 1 credit; fetches 1-hop related videos (1.5s fail-open timeout) |
| `/ss`, `/ss/:id`            | `POST/GET` | Public immutable JSON                                                                                                                                         | `static` Blob store                                                                   | Shareable collection links (cleaned >100d by `cleanupSharedCollections.ts`)                             |
| `/search-albums`            | `GET`      | Edge cached                                                                                                                                                   | `music.youtube.com` (`WEB_REMIX`)                                                     | Production album search                                                                                 |
| `/music-search-suggestions` | `GET`      | `s-maxage=86400, stale-while-revalidate=3600`                                                                                                                 | `music.youtube.com` (`WEB_REMIX`)                                                     | Production YTM autocomplete                                                                             |

### 4.4 Direct Browser ↔ External Connections

| Feature                  | Module                                                       | Destination(s)                                                                              | Notes                                                         |
| :----------------------- | :----------------------------------------------------------- | :------------------------------------------------------------------------------------------ | :------------------------------------------------------------ |
| Stream lookup & failover | `src/modules/getStreamData.ts`                               | `streamCache` → `/api/community?id=` → 5 Invidious instances (or custom) → `/s/:id`         | Custom `invidiousInstance` skips Community & hosted fallback  |
| Music fast-path          | `src/modules/jioSaavn.ts`                                    | `https://fast-saavn-nine.vercel.app/api` → `aac.saavncdn.com`                               | Alternate AAC audio lookup for song items                     |
| Search & suggestions     | `src/modules/getSearchResults.ts`, `getSearchSuggestions.ts` | 5 public Invidious instances + Netlify Edge (`/search-albums`, `/music-search-suggestions`) | Client failover remembers working instance                    |
| Radio / mixes            | `src/modules/getRadio.ts`                                    | 5 public Invidious instances                                                                | Queue continuation / radio mixes                              |
| Discover MGR index       | `src/modules/discover.ts`                                    | `https://n-ce.github.io/Moods-And-Genres-Dataset/mgr-index.json`                            | Cached 24h in `localStorage`; joins locally with `featuredOn` |
| SponsorBlock             | `src/modules/sponsorBlock.ts`                                | `https://sponsor.ajay.app`                                                                  | Skipped for `"- Topic"` / `isMusic` tracks                    |
| Synced lyrics            | `src/features/Player/Lyrics.tsx`                             | `https://lrclib.net/api`, `https://karalyr.com/api`                                         | Cached in-memory by track key                                 |
| Artwork                  | `src/utils.ts`, `src/modules/audioCache.ts`                  | `wsrv.nl` proxy → `i.ytimg.com`, `yt3`/`lh3.googleusercontent.com`                          | Cached as `.thumb` (16:9) or `.sq.thumb` (1:1) in OPFS        |
| SongShift import         | `src/modules/importSongshiftStreams.ts`                      | Piped API                                                                                   | Metadata lookup during file import                            |
| Navidrome (optional)     | `src/modules/navidrome.ts`                                   | User-configured OpenSubsonic server                                                         | Namespaced `nd:<id>` tracks; never submitted to Community     |

---

## 5. Key End-to-End Flows

### 5.1 Playback & Community Resolution Flow

```mermaid
sequenceDiagram
    participant UI as Player (playback.ts)
    participant OPFS as OPFS opus_cache
    participant LS as streamCache (localStorage)
    participant CS as /api/community (Netlify Blobs)
    participant IV as Invidious Pool (1..5)
    participant YF as /s/:id (RapidAPI Fallback)
    participant DISC as di.scover.workers.dev/related

    UI->>OPFS: 1. Check <id>.opus (unless cachingMode === "off")
    alt OPFS hit
        OPFS-->>UI: Blob URL (0 network)
    else OPFS miss
        UI->>LS: 2. Check streamData_<id> (unexpired)
        alt Cache miss
            UI->>CS: 3. GET /api/community?id=<id> (CS stage)
            alt Community hit
                CS-->>UI: Expanded stub + proxy
            else Miss
                UI->>IV: 4. Try current proxy, then shuffled INSTANCES (IV1..IV5)
                alt All Invidious fail
                    UI->>YF: 5. GET /s/:id (Accept: application/json + X-Community-Token)
                    par Parallel fail-open (1.5s)
                        YF->>DISC: GET /related?id=<id>
                    and
                        YF->>YF: RapidAPI /dl + decrement 1 credit
                    end
                    YF-->>UI: Streams + recommendedVideos (proxy: "")
                end
            end
        end
    end
    Note over UI,CS: On audio.onplaying (proxied, non-community, non-custom, non-fallback):
    UI--)CS: POST /api/community (diff-compressed stub -> +1 credit)
    UI--)DISC: POST /related (recommendedVideos edges, zero-credit, if discover enabled)
```

### 5.2 CloudSync v2 Data Flow (Client ↔ Worker ↔ `UserSyncDO`)

See [`docs/systems/cloud-sync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md) for full protocol, coalescing rules, and scheduling state machine.

1. Local mutations (`addToCollection`, `removeFromCollection`, `deleteCollection`, `renameCollection`, `createCollection`, `recordCollectionReplace`, `saveLists`, `saveAlbumToLibrary`, `removeAlbumFromLibrary`, `metadataFixer`, dynamic playback repair) write immediately to `localStorage` + IndexedDB (`trackStore`), then enqueue compact coalesced ops into `dbsync_ops` (strictly skipping `cached`).
2. After debounce (`45s` normal / `3 min` history-only / `3 min` max-wait), visibility return (`10 min` passive / `30s` if dirty), `online`, `pagehide` (`keepalive <= 60 KB`), or manual trigger, `cloudSync.ts` sends a single `POST /api/v2/sync` with `Authorization: Bearer <64-hex>` and `{ sinceRev, ops }`.
3. `UserSyncDO` applies ops atomically on top of the current `entries` rows, bumps monotonic `rev` once (only if state actually changed), and returns post-merge values for any entries modified by another device since `sinceRev`.
4. Client subtracts only the acked snapshot from `dbsync_ops`, incrementally writes updated tracks via `putTracks`, garbage-collects unreferenced local tracks **while exempting `library_cached`**, and persists `dbsync_rev` + `dbsync_last_sync`.

### 5.3 App Boot Order (`src/index.tsx` + `src/modules/start.ts`)

1. Normalize path routes (`/s/:id`, `/album/:id`, `/artist/:id`, `/channel/:id`, `/playlist/:id`) to query params.
2. Activate initial view (`discover`, `library`, `navidrome`, or `search`) and trigger any list/search/playback params.
3. In prod, register custom `sw.js`.
4. `await initTrackStore()` (migrates legacy `library_tracks` from `localStorage` if present, hydrates `memoryTracks` from `idb_catalog`).
5. `seedReservedCollections()` → `cleanseLibraryData()` (guarded by `isTrackStoreInitialized()`, preserves `img`/`albumId`/`albumTitle`, incremental IDB writes).
6. `getCachedTrackIds()` (fire-and-forget OPFS orphan reconciliation — strictly **after** `cleanseLibraryData()`).
7. Lazy-run `metadataFixer.runMetadataFixer()` (sibling authorId cross-ref → `POST /api/catalog`).
8. If `config.dbsync` is set: `initSyncLifecycle()` (`visibilitychange`, `online`, `pagehide`) + `maybeBootSync()` (0 requests if clean and synced `< 10 min` ago).

---

## 6. Spec Alignment Status

All living specs under `docs/systems/` (`architecture.md`, `cloud-sync.md`, `offline-opfs.md`, `community.md`, `streaming.md`, `library-state.md`, `catalog.md`, `technologies.md`) were reconciled with the actual codebase on 2026-12-31. Legacy `TRACKS_DB` / `sharedTracks.ts` / `/api/tracks/batch` have been removed.
