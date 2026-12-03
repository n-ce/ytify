# ytify Lean Rebuild Plan ("17M → 300K" Compression)

> **Status:** Active Master Plan (supersedes all prior `docs/plan-*.md` drafts for the clean-canvas rebuild)  
> **Goal:** Restore the entire architecture into one human mental model, eliminate Frankenstein sprawl and half-landed migrations, hit `<= 23.5 KB` gzipped initial JS entry, and align code + docs into one source of truth.

---

## 1. Core Boundaries & Non-Goals

- **YouTube-first, Invidious-only web extraction:** No P2P/WebTorrent, no external relays, no JioSaavn (`fast-saavn`), no Netlify RapidAPI bot-evasion (`stream.ts`), no Last.fm (`/similar`). If Invidious fails on the web, fail cleanly and honestly.
- **Major platform is Web PWA.** Android APK is supplementary (a WebView wrapper exposing a thin native InnerTubeX bridge for local stream resolution when present).
- **Navidrome support (opt-in):** ytify acts as a clean frontend for a user's Navidrome instance (and optionally pushes OPFS `.opus` tracks to it).
- **Zero spec bloat:** Do not split into `ports/` / `adapters/` / `services/` ceremony (`plan-modularization.md` is rejected). Keep cohesive modules, zero circular imports, zero dead code (`knip`), and one living architecture map.

---

## 2. Git Setup & Clean Canvas Strategy

Local `main` (`1c4a8f7`) is behind `origin/main` (`7b423a7`) and holds ~82 uncommitted WIP files (`idb` `trackStore.ts`, `author` → `artists[]`, `tokens.css`, etc.).

Before starting Slice 1:
```powershell
git checkout -b wip/pre-lean
git add -A && git commit -m "wip: snapshot local changes before lean canvas"
git fetch origin
git checkout -b lean origin/main   # or `next`
```
- `lean` (or `next`) starts clean from `origin/main`, replacing `src/` incrementally via vertical slices rather than creating a 4th permanent sibling folder (like `Moods-And-Genres-Dataset/PeerMusic/`).
- Preserve existing user data contracts (`localStorage` `config`/`drawer`/`library_*`, IndexedDB `idb_catalog`, OPFS `opus_cache`, and `UserSyncDO` wire protocol) so existing users never lose their libraries.

---

## 3. Framework Decision (Lock at Kickoff)

| Option | Why Consider | Trade-off |
| :--- | :--- | :--- |
| **Svelte 5** *(Recommended for UI rebuild)* | Tiny runtime (~2–4 KB gzip vs Solid 2's 6× growth); `.svelte.ts` runes eliminate Solid's plain-object-vs-signal split (`config.ts` workaround); built-in transitions fit the morphing NavBar+SearchBar; unifies stack with `PeerMusic` & `Repeer`. | Requires rewriting UI components (`features/`, `components/`). Lazy-loading routes keeps entry `<= 23.5 KB` gzip. |
| **Solid 1.9** | Zero UI rewrite; keeps existing JSX & tiny runtime. | Must stay on Solid 1.x (avoid Solid 2 bloat) and manually consolidate `store.ts` + `config.ts` + break lazy-view cycles. |

---

## 4. Target Architecture

### 4.1 What Gets Cut (Immediate Simplification)
- `src/modules/jioSaavn.ts` + `store.useSaavn` (Vercel `fast-saavn` down / non-YT dependency).
- `netlify/edge-functions/stream.ts` RapidAPI proxy + `STREAM_AUTH_SALT` WebCrypto HMAC in `src/modules/getStreamData.ts` *(either delete `stream.ts` outright or reduce to static OG-tag preview HTML only)*.
- `src/backend/getSimilar.ts` Last.fm API dependency (`ws.audioscrobbler.com`).
- Dead code & half-landed leftovers flagged during audit:
  - `unsubmitted_ids` unused IDB store in `trackStore.ts`
  - `setCacheLimit` no-op in `library.ts` & unused `totalBytes` scan in `audioCache.ts`
  - Dead `#clearListBtn` in `List/Dropdown.tsx`
  - Dead `case "featured":` in `src/backend/worker.ts` & retired routes in `vite.config.ts` (`cron`, `gallery`, `recommend`, `stream-gate`)
  - Stale/conflicting `docs/plan-*.md` files (archived once `lean` is underway) and drifted claims in `docs/systems/*.md` (`CatalogDO`, Blobs cooldown, `cacheLimit`).

### 4.2 What Gets Kept / Transplanted (Hard-Won Internals)
- **`src/backend/`:** InnerTube handlers (`getAlbum`, `getArtist`, `getChannel`, `getPlaylist`, `getSearch`, `getSubFeed`, `getSongData`, `getFeatured`), static shard loader (`getCatalog.ts` against `Moods-And-Genres-Dataset`), `UserSyncDO.ts`, `localAdapter.ts`. Clean up `worker.ts` response helpers & unify shared pure utilities into a single isomorphic `common.ts`.
- **Persistence & Media Engines:**
  - `trackStore.ts` (`idb` `idb_catalog` + `memoryTracks` + `library_tracks` migration, preserving `artists[]` schema).
  - `audioCache.ts` (OPFS `opus_cache/*.opus`, `.thumb`, `.sq.thumb`, shared `art_*`).
  - `cloudSync.ts` — **must fix split-brain bug**: `pullFullLibrary` & `pushFullLibrary` currently read/write `localStorage["library_tracks"]` instead of `trackStore`.
  - `playback.ts`, `sponsorBlock.ts`, `mediaSession.ts`, `metadataFixer.ts`, `utils.ts`, and `src/locales/*.json`.
- **Fix `artists[]` migration seams:** Update `finder.ts` (if kept), `Lyrics.tsx`, and `getRecommendations` (currently reading `author` / `author.slice(0, -8)`) to use `getTrackAuthor()` / `artists[]`.

### 4.3 New / Rebuilt Core Spine
1. **Single Reactive State + Auto-Persistence:** One consolidated state module (`.svelte.ts` runes or single `createStore`) holding `app`, `config`, `drawer`, `player`, `queue`, `search`, `list` — no circular imports, no component refs inside state, automatic `localStorage` persistence.
2. **Fluid Combined NavBar + SearchBar:**
   - One cohesive shell component driving navigation, search input, and MiniPlayer visibility without CSS/layout hacks:
   - **Portrait:** SearchBar rises smoothly directly atop the bottom NavBar, temporarily replacing the MiniPlayer while active.
   - **Landscape:** Clicking the Search item in the NavBar smoothly morphs/expands the Search label inline into the SearchBar.
3. **Pure Stream Boundary (`resolveStream(id, signal)`):**
   - Priority: `OPFS cache` → `window.ytifyNative?.getStream(id)` (Android WebView + InnerTubeX bridge when present) → `Invidious` (`/api/v1/videos/:id`).
   - Single unified Invidious instance list (merge the split lists in `getStreamData.ts` & `getRadio.ts`). If all fail, surface a clean error.
4. **Zero-Last.fm Recommendations:**
   - Replace Last.fm `/similar` with Invidious mixes (`RD${id}` via `getRadio.ts` / `recommendedVideos`) and/or `Moods-And-Genres-Dataset` (`trackIndex.json` + `RDCLAK5uy_.json`) co-occurrence.
5. **Navidrome Integration (Slice 4, Opt-In):**
   - **Browse & Stream:** OpenSubsonic / Subsonic REST client (`ping.view`, `getAlbumList2`, `getAlbum`, `search3`, `stream.view`) keyed off user-configured `{ serverUrl, username, token/salt }` in `config`.
   - **OPFS `.opus` Upload / Sync:** Note that standard Subsonic/Navidrome APIs are read-only (no native audio upload endpoint). Pushing locally cached `.opus` files requires either a configured WebDAV / tiny companion upload endpoint pointing into Navidrome's library watch folder followed by Subsonic `startScan.view`. Keep this strictly behind an explicit user-configured upload URL.

---

## 5. Vertical Execution Slices

1. **Slice 1 — Clean Canvas & Shell Spine:** Snapshot WIP, branch `lean` from `origin/main`, lock Svelte 5 vs Solid 1.9, build unified state + CSS tokens/layout + fluid **NavBar/SearchBar/MiniPlayer** morph + bare **Player** + `resolveStream` (Invidious + optional `window.ytifyNative` hook). Verify `<= 23.5 KB` gzip entry.
2. **Slice 2 — Playback, Search & OPFS:** Wire Search view, Queue, `playback`, `audioCache` (OPFS), `sponsorBlock`, and `mediaSession`.
3. **Slice 3 — Library, IDB & Sync Polish:** Transplant `trackStore` + `library` + `metadataFixer`, fix `cloudSync.ts` IDB split-brain, and unify `List` (retiring `LocalSearch.tsx` + `finder.ts` into virtual `All Tracks` + `favorites`/`liked` merge + chip filters from `plan-unified-tracks-collection-and-filters.md`).
4. **Slice 4 — Backend Trim, Navidrome & Docs Reset:** Replace Last.fm `getSimilar.ts` with dataset/RD-mix recommendations, clean `worker.ts` + `common.ts`, remove `stream.ts` RapidAPI fallback, add opt-in Navidrome client, and archive all superseded `docs/plan-*.md` files + sync `docs/systems/*.md` to reality.
