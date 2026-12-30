# Library Collections & State Specification

## Purpose

Provide a local-first, user-managed library of audio items organized into collections, backed by synchronous `localStorage` ID arrays + lightweight headers, IndexedDB track metadata (`idb_catalog`), OPFS offline audio (`opus_cache/`), and CloudSync v2.

---

## Requirements

### REQ-LC-001: Built-in Collections

| Collection    | Source                           | Behavior                                     |
| :------------ | :------------------------------- | :------------------------------------------- |
| `history`     | Auto on play (`config.history`)  | Prepend, capped at **1,000** client & server |
| `favorites`   | User action                      | Prepend                                      |
| `liked`       | User action                      | Prepend                                      |
| `listenLater` | User action                      | Append                                       |
| `channels`    | Subscriptions                    | `Channel[]` headers (`localStorage`)         |
| `playlists`   | Saved playlists                  | `Playlist[]` headers (`localStorage`)        |
| `albums`      | Saved albums                     | `Album[]` headers (`localStorage`)           |
| `cached`      | `cachingMode` `auto`/`on-demand` | OPFS-backed, smart eviction, device-local    |
| custom        | User created                     | Append (sortable in UI)                      |

`cached` is a pseudo-collection excluded from `getCollectionsKeys()` and CloudSync v2. The legacy virtual `discovery` pseudo-collection and Library `Featured` tab were removed (replaced by the dedicated `Discover` top-level view at `?discover`).

### REQ-LC-002: Storage Split & Track Metadata

- **`localStorage`**: `library_<name>` holds `string[]` ID lists; `library_channels` / `library_playlists` / `library_albums` hold `ListItem[]` headers; `library_meta` holds local UI sort timestamps only (no longer used for sync conflict math).
- **IndexedDB (`idb_catalog` / `tracks`)**: Holds canonicalized `TrackItem` objects (`id`, `title`, `author`, `authorId`, `duration`, `modified`, optional `img`, `albumId`, `albumTitle`) plus device-local `playCount` and `lastPlayed` fields for smart OPFS eviction. Mirrored synchronously in `memoryTracks` `Map`.

### REQ-LC-003: Collection CRUD & Track Reference Counting

- **Create / Read / Update / Delete / Rename**: Full CRUD in [library.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/library.ts).
- **Reference counting**: `getReferencedTrackIds()` unions all synced collections plus `library_cached` before pruning orphan metadata from IndexedDB.
- **Rename**: Emits atomic `delete(oldName)` + `replace(newName, ids)` to CloudSync v2 (no ghost collections).
- **Drag-and-drop reorder**: [Results.tsx](file:///C:/Users/Animesh/Documents/ytify/src/features/List/Results.tsx) calls `recordCollectionReplace()`.

### REQ-LC-004: Library Cleansing & Backup

- **`cleanseLibraryData()`**: Guarded by `isTrackStoreInitialized()` (never prunes before IDB hydration). Preserves `img`, `albumId`, `albumTitle`, `playCount`, and `lastPlayed`. Writes incrementally via `putTracks()` / `deleteTracks()`.
- **`exportLibrary()`**: Exports `localStorage` `library_*` keys (excluding `cached`) **plus** `tracks: getTracksMap()` from IndexedDB.
- **`importLibrary()`**: Restores collections + `tracks` via `replaceAllTracks()` and resets the CloudSync cursor (`resetSyncCursor()`).
- **`cleanLibrary()`**: Removes `library*` keys, awaits `clearTracks()` and `clearOpusCache()`, and calls `resetSyncCursor()`.

### REQ-LC-005: CloudSync v2 Integration

- Mutations batch op recording outside loops via `recordCollectionOp`, `recordCollectionRename`, `recordListOp`, and `recordTrackUpdates` in [cloudSync.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/cloudSync.ts).
- See [cloud-sync.md](file:///C:/Users/Animesh/Documents/ytify/docs/systems/cloud-sync.md) for the full v2 protocol and scheduling rules.

### REQ-LC-006: Library Hub Tabs & URL Flag

- URL flag: pure boolean `?library` (stripped whenever navigating to Search, Discover, or Navidrome).
- Tabs (`config.libraryTab`): `quickAccess`, `myCollections` (hidden when empty), `subfeed`, `playlists` (hidden when empty), `albums` (hidden when empty).
- Sort toggle (`config.librarySort`): `modified` (desc) or `name` (asc).
- Favorites `ArtistCarousel` renders on the `favorites` collection (no longer gated on removed `librarySections.featured`).

---

## Related Files

- `src/modules/library.ts` — Collection CRUD, `history` cap, `recordTrackPlay()` (`playCount`/`lastPlayed`), `cleanseLibraryData()`
- `src/modules/trackStore.ts` — IndexedDB `idb_catalog` + `memoryTracks` mirror
- `src/modules/cloudSync.ts` — CloudSync v2 coalesced op queue
- `src/modules/audioCache.ts` — Device-local OPFS `cached` collection
- `src/features/Library/` — Hub UI, `Dropdown.tsx` (import/export/clean), `LocalSearch.tsx`, `SubFeed.tsx`
- `src/features/List/Results.tsx` — Reorder via `recordCollectionReplace()`
- `src/features/Discover/` — Dedicated Discover view (`Featured`, `Recommended`, `Community`)
