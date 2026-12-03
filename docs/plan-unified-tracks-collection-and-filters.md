# Architecture Plan: Unified Virtual `All Tracks` Collection, `Favorites` Merge, & Chip Filters

> **Status: Active Draft (RFC)**  
> **Target System:** `ytify` (`Library`, `List`, `MediaPartials`, `library.ts`, `cloudSync.ts`)  
> **Related Specs:** [`docs/systems/library-state.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/library-state.md), [`docs/systems/ui.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/ui.md), [`docs/systems/cloud-sync.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md)

---

## 1. Context & Motivation

Currently, browsing all local tracks lives in a separate `Tracks` tab inside [`Library`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/index.tsx) via [`LocalSearch.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/LocalSearch.tsx) and [`finder.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/finder.ts), with several structural drawbacks:

1. **Feature disparity vs `List` collections:** `LocalSearch` lacks **Play All**, **Enqueue All**, **Mark Mode** (bulk select/enqueue/add to collection), and 4-axis sorting (`modified`, `name`, `artist`, `duration`).
2. **Split render/search paths:** When the search bar is empty, `LocalSearch` dumps every track in `library_tracks` into the DOM at once (no pagination). When typing, `finder.ts` ignores the Library sort toggle and hard-caps at 50 items with a dead-end `"Too many results"` message.
3. **Redundant `favorites` vs `liked` split:** [`LikeButton.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/components/MediaPartials/LikeButton.tsx#L12-L14) currently routes songs to `"favorites"` (`ri-heart`) and videos to `"liked"` (`ri-thumb-up`) solely to separate songs from videos into two Quick Access lists. Once `List` supports media-type chip filtering (`Songs` / `Videos`), maintaining two separate collections is unnecessary and causes tracks whose metadata later heals from video → song to split across collections.

### Core Goals

1. **Retire the `Tracks` tab (`LocalSearch.tsx` + `finder.ts`)** and elevate **All Tracks** to a virtual collection inside **Quick Access** (opened in `List`, alongside `Cached` and `Discovery`).
2. **Introduce an all-chips filter bar** (zero dropdowns; categories separated by vertical divider lines) inside `List`, giving **all** collections—`All Tracks`, `History`, `Favorites`, `Listen Later`, `Cached`, `Discovery`, and custom collections—consistent type, duration, and batch-size filtering.
3. **Combine `favorites` and `liked` into a single `favorites` collection**, with safe local, import, and CloudSync migration.
4. **Make `Play All`, `Enqueue All`, and `Mark Mode` filter-aware** in `List`.
5. Stay strictly within ytify's **Zero-Bloat Budget** ($\le 23.5\text{ KB}$ initial JS gzipped, $< 200\text{ KB}$ total, zero new npm dependencies).

---

## 2. All-Chips Filter Bar Design (`List`)

### 2.1 Visual Structure (Zero Dropdowns)

All filter controls are pill chips rendered in a wrapping flex row below the `List` header / `sortBar`, with vertical hairline dividers (`1px`) separating distinct categories:

```text
[Songs] [Videos]  |  [< 5m] [< 10m] [10m+]  |  [20] [50] [All]
```

- **Category 1 — Media Type** (mutually exclusive toggle chips; tap active chip again to clear):
  - `Songs`: matches `isTrackMusic(item) === true` (using [`isTrackMusic`](file:///C:/Users/Animesh/Documents/ytify/src/utils.ts#L305-L310) so both `artists[]` and legacy `- Topic` tracks match accurately).
  - `Videos`: matches `isTrackMusic(item) === false`.
- **Category 2 — Duration** (mutually exclusive toggle chips; tap active chip again to clear):
  - `< 5m`: `0 < seconds < 300`
  - `< 10m`: `0 < seconds < 600`
  - `10m+`: `seconds >= 600`
  - Computed via [`parseDuration`](file:///C:/Users/Animesh/Documents/ytify/src/utils.ts#L1-L7), safely treating `"Live"` or empty/unparseable durations as non-matching when a duration filter is active (or explicitly checking `seconds > 0`).
- **Category 3 — Batch / Page Size** (always has 1 active selection; defaults to `20`):
  - `20`: renders 20 results initially and appends 20 at a time via `IntersectionObserver` (or a `"Show more"` sentinel).
  - `50`: renders 50 results initially and appends 50 at a time.
  - `All`: renders the entire filtered list immediately (useful for `Mark All` or quick scrolling on medium lists).

### 2.2 Component & Styling Approach

- Reuse pill styling conventions from [`ChoiceChips.css`](file:///C:/Users/Animesh/Documents/ytify/src/components/ChoiceChips.css) (`--onBg`, `--border`, `--radius-round`, active `--text` / `--bg` inversion).
- Because [`ChoiceChips.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/components/ChoiceChips.tsx) uses `<input type="radio">` (which does not natively uncheck on repeat click), the filter bar can either:
  - Use `<button type="button" aria-pressed={...}>` toggle chips for Type and Duration, and `<ChoiceChips>` (or radio/button pills) for Batch Size (`20 | 50 | All`), wrapped in a compact shared component `src/features/List/FilterChips.tsx` (or `src/components/FilterChips.tsx`).
- Vertical dividers use a simple `<span class="filter-divider" aria-hidden="true" />` (`width: 1px; height: 1.1rem; background: var(--border)` / low-opacity `var(--text)`).
- **Empty filtered state:** When active filters + search match 0 items (while the underlying collection is non-empty), show a fallback card with a `"Clear filters"` action button.

---

## 3. Virtual `All Tracks` Collection & Unified `List` Pipeline

### 3.1 `All Tracks` Virtual Collection

Add `ALL_TRACKS_COLLECTION = "tracks"` (or `"allTracks"`) as a third pseudo-collection alongside `CACHED_COLLECTION` and `DISCOVERY_COLLECTION` in [`src/modules/library.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts):

- **Excluded from `getCollectionsKeys()`:** Added to `PSEUDO_COLLECTIONS` so it never creates a `library_tracks` array in `localStorage` or syncs as a collection key.
- **Registered in `RESERVED_COLLECTIONS`:** e.g. `tracks: ["ri-music-2-fill", "library_tracks"]` (or `"All Tracks"`), rendered in [`Collections.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Collections.tsx) under `quickAccess`.
- **Source data in `getCollectionItems(ALL_TRACKS_COLLECTION)`:**
  - Reads `Object.values(getTracksMap())`.
  - Default order: `modified` descending (`(b.modified || 0) - (a.modified || 0)`), then honors `sortCollection(items, config.sortBy, config.sortOrder)` when the user changes `sortBar` in `List`.
- **Virtual collection guards in `List`:**
  - `All Tracks`, `Cached`, and `Discovery` are read-only/virtual: hide `Delete Collection`, `Rename Collection`, `Share Collection`, and `Clear All` in [`List/Dropdown.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/List/Dropdown.tsx).
  - Allow 4-axis sorting (`sortBar`: `modified`, `name`, `artist`, `duration`, `asc`/`desc`) for `All Tracks` (and optionally `Cached` / `Discovery` if desired).
  - Keep `Play All`, `Enqueue All`, `Mark Mode` (add to collection / enqueue), and `Search within List`.

### 3.2 Unified Filtering + Pagination Pipeline in `List`

Currently in [`src/modules/library.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts#L788-L817), `getLocalCollection()` slices `sortedIds` to 20 items and appends batches into `listStore.list`, while [`List/index.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/List/index.tsx#L73-L88) runs `searchQuery` against `getSourceItems()`.

Unifying this cleanly:

1. **Full source resolution (`getSourceItems()`):**
   - For local collections (`listStore.type === "collection" && !listStore.isShared`), `getSourceItems()` holds the full sorted `TrackItem[]` array in memory.
   - For remote lists (`playlist`, `channel`, `album`, shared collections), source is `listStore.list`.
2. **Filter stage (`filteredItems` memo):**
   - Applies `searchQuery` (title / `getTrackAuthor(item)` via `normalizeText`), `typeFilter` (`songs` / `videos`), and `durationFilter` (`< 5m` / `< 10m` / `10m+`) in one memo over `getSourceItems()`.
3. **Display pagination stage (`visibleItems` memo):**
   - Slices `filteredItems()` to `loadedLimit()` (initialized from `batchSize` chip: `20`, `50`, or `Infinity` for `All`).
   - An `IntersectionObserver` attached to the bottom sentinel of `.listContainer` increments `loadedLimit` by `batchSize` (`20` or `50`) whenever more filtered items remain.
   - Changing any filter or `searchQuery` resets `loadedLimit` back to `batchSize` (`20` / `50` / `Infinity`).
   - Result: Filtering/searching always operates across the **entire** collection (even if the collection has 1,000+ items), while the DOM only renders `20` (or `50`) rows at a time!
4. **Filter-aware actions:**
   - `MarkBar` in [`List/index.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/List/index.tsx#L112-L114) uses `filteredItems()`.
   - `Play All` and `Enqueue All` in [`List/Dropdown.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/List/Dropdown.tsx#L99-L124) should receive/use the active `filteredItems()` when filters or search are active (falling back to full collection otherwise).

### 3.3 Retiring `Tracks` Tab, `LocalSearch.tsx`, & `finder.ts`

- Remove `"tracks"` from `LIBRARY_TABS` and `LibraryTab` in [`src/config.ts`](file:///C:/Users/Animesh/Documents/ytify/src/config.ts#L19-L36) (existing persisted `libraryTab === "tracks"` automatically falls back to `"quickAccess"` via line 153).
- Remove `LocalSearch` import, tab entry, and `<Show when={activeTab() === "tracks"}>` from [`src/features/Library/index.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/index.tsx).
- Delete [`src/features/Library/LocalSearch.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/LocalSearch.tsx) and [`src/modules/finder.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/finder.ts) (plus any unused `library_too_many_results` / `library_search_placeholder` / `library_no_tracks` locale keys if unreferenced elsewhere).

---

## 4. Combining `favorites` and `liked`

### 4.1 Canonical Collection & UI Updates

- **Surviving collection key:** `"favorites"` (`ri-heart-fill`, `library_favorites`).
  - Keeping `"favorites"` avoids breaking [`ArtistCarousel.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/List/ArtistCarousel.tsx), [`Featured.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Featured.tsx#L31), and [`rankFavoriteArtists`](file:///C:/Users/Animesh/Documents/ytify/src/utils.ts#L345-L357), all of which read `"favorites"` and already ignore non-music items via `if (!isTrackMusic(track)) return;`.
- **[`LikeButton.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/components/MediaPartials/LikeButton.tsx):**
  - Always reads/writes `"favorites"` with `ri-heart` regardless of `isTrackMusic(item())`.
- **Thumbnail framing ([`StreamItem.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/components/StreamItem.tsx#L55-L57), [`ActionsMenu/index.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/components/ActionsMenu/index.tsx#L41-L43)):**
  - Ensure `useAlbumThumb` requires `isMusic && (context?.src !== "collection" || context?.id === "favorites")` so videos inside `Favorites` never trigger square album-art cropping.
- **Configuration & Reserved Lists:**
  - Remove `liked` from `RESERVED_ORDER` and `RESERVED_COLLECTIONS` in [`src/modules/library.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts), `LibrarySections` / `defaultLibrarySections` in [`src/config.ts`](file:///C:/Users/Animesh/Documents/ytify/src/config.ts), `SECTIONS` in [`ConfigureModal.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/ConfigureModal.tsx), and `reservedCollections` in [`src/store.ts`](file:///C:/Users/Animesh/Documents/ytify/src/store.ts#L806-L815).

### 4.2 Migration & Backward Compatibility

1. **Local Migration (`migrateLikedToFavorites()`):**
   - Run during library initialization (after `initTrackStore()` so `tracksMap` is available).
   - If `library_liked` exists in `localStorage`:
     - Merge IDs from `library_favorites` and `library_liked`, deduplicating while ordering by `(track?.modified || 0)` descending when timestamps are available (otherwise preserving `favorites` + `liked` order).
     - Save merged array to `library_favorites`, update `library_meta.favorites`, delete `library_liked` and `library_meta.liked`.
     - If `dbsync` is enabled, mark `"favorites"` dirty / `"liked"` deleted (or keep sync resilient—see below).
2. **Cloud Sync Resilience ([`src/modules/cloudSync.ts`](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts)):**
   - During `pull` / initial sync (`updatedCollections` loop, lines 396–458): if a remote payload includes key `"liked"` (from an older client or pre-migration server state), **never** write `library_liked` locally; instead union-merge those IDs into `library_favorites` and refresh `currentMeta.favorites = now` so the unified list syncs upstream.
3. **JSON Library Import ([`src/features/Library/Dropdown.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/Dropdown.tsx#L16-L38)):**
   - When importing a backup JSON file containing `importedData.liked`, merge its entries into `library_favorites` instead of writing a deprecated `library_liked` key.

---

## 5. Open Decisions to Confirm Before Implementation

1. **Merged Collection Label:** Keep **"Favorites"** (`ri-heart-fill`) or rename display label to **"Liked Audios"** while keeping `"favorites"` as the storage key?
2. **Where Filter Chips Appear in `List`:**
   - Apply only to `listStore.type === "collection"` (local & shared collections, including `All Tracks`), or also show `[Songs] [Videos] | [< 5m] [< 10m] [10m+]` on YouTube playlists / channels opened in `List`?
3. **Search & Filter Visibility on `All Tracks`:**
   - Should the filter chip row always be visible on `List` collections, and should opening `All Tracks` auto-open `Search within List` (or keep it toggled via the header search icon)?
4. **Duration & Batch Presets:** Confirm final chip labels/thresholds:
   - Duration: `< 5m`, `< 10m`, `10m+` (or include `< 30m` / `30m+`?)
   - Batch size: `20`, `50`, `All` (and whether batch size should persist in `config` or reset to `20` per visit).
5. **`All Tracks` Availability in Quick Access:** Always visible in Quick Access, or toggleable in [`ConfigureModal.tsx`](file:///C:/Users/Animesh/Documents/ytify/src/features/Library/ConfigureModal.tsx)?

---

## 6. Implementation Phases & Verification

### Phase 1: Pure Filter, Merge, & Track Classification Helpers + Unit Tests
- Add pure helper(s) (e.g., `filterTracks()`, `mergeUniqueIds()`, duration threshold matching) in `src/utils.ts` or a dedicated tested helper module.
- Write unit tests in `scripts/` covering:
  - `Songs` vs `Videos` classification (`artists[]`, `- Topic`, plain channel).
  - Duration bounds (`< 5m`, `< 10m`, `10m+`, `"Live"`, empty string).
  - `liked` + `favorites` deduplicated merge preserving order / `modified` sort.

### Phase 2: `favorites` + `liked` Consolidation & Migrations
- Update `LikeButton.tsx`, `StreamItem.tsx`, `ActionsMenu/index.tsx`, `config.ts`, `ConfigureModal.tsx`, `store.ts`, `library.ts`, `cloudSync.ts`, and `Library/Dropdown.tsx`.
- Update [`docs/systems/library-state.md`](file:///C:/Users/Animesh/Documents/ytify/docs/systems/library-state.md) to reflect the updated built-in collections (`REQ-LC-001`, `REQ-LC-009`).

### Phase 3: `All Tracks` Virtual Collection & `List` Chip Filters
- Add `ALL_TRACKS_COLLECTION` to `library.ts` and `Collections.tsx`.
- Build the all-chips `FilterChips` component + CSS (with vertical category dividers).
- Unify `List/index.tsx`, `List/Results.tsx`, and `List/Dropdown.tsx` around filtered source items + `20 | 50 | All` `IntersectionObserver` pagination + filter-aware `Play All` / `Enqueue All`.
- Remove `Tracks` tab, `LocalSearch.tsx`, `finder.ts`, and obsolete locale strings.

### Verification (Definition of Done)
- `bun fmt && bun lint`
- `bun test scripts/`
- `bun run tsc --noEmit`
- `bun run build` (verify initial JS entry $\le 23.5\text{ KB}$ gzipped and total $< 200\text{ KB}$ gzipped).
