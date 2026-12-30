# Plan: Lookup-Scoped Artist/Album Catalog & ATV Discovery

> **Status:** Active Draft (Scope Definition — Working Note)
> **Supersedes / Reframing:** Clarifies the exact scope behind earlier plans (`plan-mgr-catalog-sync-architecture.md`, `plan-normalized-catalog-architecture.md`, `plan-omv-atv-counterpart-mapping.md`, `plan-cloudflare-gh-action-track-offload.md`, `plan-opfs-catalog-decoupled-cloudsync.md`) and the nested prototypes (`Moods-And-Genres-Dataset`, `PeerMusic`, `Repeer`).

---

## 1. Why This Exists (Core Goals)

This started with **Featured in Library** ([Featured.tsx](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Featured.tsx), [getFeatured.ts](file:///C:/Users/Animesh/Documents/ytify/src/backend/getFeatured.ts)) and evolved around four concrete problems in ytify:

1. **Official YouTube playlists are noisy with OMVs instead of ATVs.**
   - ytify cares specifically about **ATVs (Audio Track Videos)** for songs because they carry reliable, structured metadata: clean **artist**, **album**, and **year** (not inferred guesses).
   - Clean song metadata also lets ytify resolve playback via its **`fast-saavn` layer** ([jioSaavn.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/jioSaavn.ts), triggered from [playback.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/playback.ts#L282-L287)) before falling back to Invidious.
   - Generic videos (podcasts, talks, live clips, UGC, OMVs) remain first-class audio streams in ytify — they simply do not pretend to be ATVs.
2. **ytify lacked a discovery feed.**
   - That gap is partly what Library `Featured` tried to fill (fetching artists' `"Featured on"` curated playlists `RDCLAK5uy_...`).
   - Offering **Moods & Genres playlists with ATV-filtered items** provides clean, high-signal song discovery without the noise of OMV-heavy playlists.
3. **The local library lacks album context (duplicate thumbnail IDs).**
   - Today, if 5 songs from the same album exist in the library, each stores its own thumbnail ID independently instead of sharing a single album entity (cover art, album title, year, artist).
4. **Inheriting playlist connections for recommendations.**
   - Beyond metadata and clean playlists, a second goal of looking at Moods & Genres (MGR) was deriving **playlist-to-playlist connections** so ytify can inherit that graph and reuse it for local/on-device recommendations without running a heavy recommendation backend.

---

## 2. Hard Non-Goals (What We Explicitly Drop)

These are the traps from earlier iterations that we are **not** doing again:

- **NO OMV → ATV conversion or fuzzy matching.**
  - It is expensive, inferred, and not real ground-truth data. We only work with real ATV items reported directly by YouTube Music payloads.
- **NO unbounded MGR / recommended-playlist crawling.**
  - `PeerMusic`'s `nodes` model had the right core insight (each playlist has only a few ATVs, so aggregate ATVs across the shelf).
  - Where it went too far was recursively following recommended/related playlists from every playlist on MGRs. That caused an explosion in breadth and repo size:
    - `Moods-And-Genres-Dataset`: `181.18 MB` data / `410.69 MB` `.git`
    - `PeerMusic`: `102.75 MB` data
    - `Repeer`: `21.85 MB` data / `14.46 MB` `.git`
- **NO committing mutated bulk datasets into GitHub history.**
  - Git cannot sustainably absorb daily/weekly mutations of large JSON datasets.
- **NO live `CatalogDO` SQLite write-through** (retired after hitting Cloudflare DO's 100k/day write quota) and **NO `ytmgr` Vercel scraper dependency**.
- **NO `getInfo` / direct player scraping** (per `AGENTS.md`). Metadata comes strictly from natural browse/album/artist/playlist payloads.

---

## 3. Core Architectural Rule: Breadth Locked by ytify Lookups

Instead of crawling all of YouTube Music to build a global catalog:

> **Scope = only the artists, albums, and featured playlists that ytify users actually look up or interact with.**

This bounds the dataset naturally:

| Entity                                             | In Scope?     | Why                                                                                    |
| -------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------- |
| **Artists** (interacted with in ytify)             | Yes           | Anchor for `Featured` playlists, albums, and recommendations                           |
| **Albums** (for looked-up songs/artists)           | Yes           | Single source of truth for album title, year, artist, and shared square thumbnail ID   |
| **Featured / Curated Playlists** (`RDCLAK5uy_...`) | Yes (bounded) | ATV-filtered discovery feed + playlist connection edges tied to in-scope artists/songs |
| **ATV track metadata**                             | Yes           | Clean metadata for library hydration, album linking, and `fast-saavn` resolution       |
| **OMV → ATV mappings**                             | **No**        | Expensive and inferred                                                                 |
| **Unbounded related-playlist crawl**               | **No**        | Blows up dataset breadth and storage                                                   |

---

## 4. What Earlier Experiments Taught Us (Keep vs. Leave Behind)

- **From `Featured` (`getFeatured.ts`):** The right trigger and UX — grounded in the user's actual artists — but fragile when it must call `yt.music.getArtist` live on the CF Worker under tighter restrictions / 403s.
- **From `PeerMusic` (`nodes`):** Good mental model for ATV sparsity (few ATVs per playlist → aggregate ATVs at shelf level) and separating ATV audio from OMV video. Leave behind: WebTorrent P2P audio and unbounded recursive crawling.
- **From `Repeer`:** Good proof that an ATV-only, hex-sharded static layout stays dramatically smaller (`~22 MB` vs `181 MB`).
- **From `ytify` itself:** Already has the right lightweight runtime pieces — IndexedDB `trackStore`, D1 `TRACKS_DB` ([sharedTracks.ts](file:///C:/Users/Animesh/Documents/ytify/src/backend/sharedTracks.ts), `INSERT OR IGNORE`, capped batches), `UserSyncDO`, `fast-saavn`, and Community Listening ([community.md](file:///C:/Users/Animesh/Documents/ytify/docs/systems/community.md)).

---

## 5. Open Questions (Still to Nail Down)

This note deliberately captures the direction before locking implementation details. Things still undecided:

1. **Where the lookup-scoped dataset lives:**
   - **Cloudflare R2** (10 GB free, $0 egress, incremental shard/object writes, native CORS — best fit if willing to enable R2 on Cloudflare)
   - **Cloudflare D1** (already wired via `TRACKS_DB` for `tracks` — could hold small `artists` / `albums` / `featured_playlists` tables if bounded tightly enough to respect free write quotas)
   - **GitHub Actions → Releases / Pages** (zero card required, **without** committing generated data back into `main`)
2. **Exact admission rule ("what counts as a ytify lookup"):**
   - Opening an artist/album page? Favoriting/saving a track or artist? Hitting `/featured`? How do we avoid junk/one-off lookups bloating the graph?
3. **Exact shape of "playlist connections" for recommendations:**
   - Edges derived from playlists sharing the same **in-scope artists**?
   - Edges from playlists sharing the same **in-scope ATV tracks**?
   - Co-appearance in an artist's `"Featured on"` shelf?
   - One-hop only (strictly no recursive expansion)?
4. **How Moods & Genres ATV-filtered playlists relate to lookup-scoped data:**
   - Keep a small, separate, non-recursive MGR snapshot (curated playlists + their own shelf ATVs only, no recommended-playlist crawl)?
   - Or filter MGR playlists down to those overlapping ytify's looked-up artists/albums?
5. **Client library album normalization:**
   - Minimal change to `TrackItem` / `library_albums` so 5 songs from the same album reference one `albumId` + thumbnail instead of duplicating thumbnail IDs per track (and how existing libraries migrate cleanly without breaking Frame-1 paint).
6. **Interaction with `fast-saavn` and dual-source items:**
   - Keep `fast-saavn` strictly for real ATV tracks with clean artist/album/year metadata; never let missing ATV fields force OMV guesses or break generic YouTube audio playback.
7. **CF Worker search 403s & backend split:**
   - Decide how artist/album/playlist lookup discovery fits while keeping general YouTube search off the CF Worker (Invidious failover + Netlify Edge suggestions/album search + Community Listening).
8. **Cleanup of older docs & nested repos:**
   - Whether/when to move superseded `plan-*.md` files into `docs/archive/`, update [catalog.md](file:///C:/Users/Animesh/Documents/ytify/docs/systems/catalog.md), and un-nest `Moods-And-Genres-Dataset` / `PeerMusic` / `Repeer`.
