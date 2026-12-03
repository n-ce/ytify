# Architectural Plan: Native Album Thumbnails, WSRV Retirement, Direct Google AVIF CDN & No-Referrer / CORS Hardening

## 1. Executive Summary & Problem Analysis

ytify currently relies on a third-party image proxy (`wsrv.nl`) for all image generation, while suffering from redundant image downloads and degraded artwork quality because tracks are not properly associated with their actual album cover art. Furthermore, removing `wsrv.nl` exposes existing `crossorigin="anonymous"` attributes and browser `Referer` headers directly to Google and YouTube CDNs, which must be addressed cleanly to prevent CORS failures and hotlink/referer rejections.

```
CURRENT ARCHITECTURE (Inefficient, Third-Party Proxy, Redundant Downloads):

   Track 1 (ID: vid_1) ──┐
   Track 2 (ID: vid_2) ──┼──▶  wsrv.nl  ──▶  i.ytimg.com/vi_webp/vid_N/mqdefault.webp
   Track 3 (ID: vid_3) ──┘    (Proxy Hop)   (15 separate 16:9 video frames cropped to square;
   (Same Album!)                             15 duplicate downloads & 15 OPFS cache files)

PROPOSED ARCHITECTURE (Direct Edge CDN, Zero Proxy, Shared Album Art, No-Referrer):

   Track 1 (ID: vid_1, img: /alb_art) ──┐
   Track 2 (ID: vid_2, img: /alb_art) ──┼──▶  yt3.googleusercontent.com/alb_art=w180-h180-ra
   Track 3 (ID: vid_3, img: /alb_art) ──┘    (Direct Google Edge CDN; Native AVIF "-ra";
   (Same Album!)                             referrerpolicy="no-referrer", no crossorigin;
                                             1 single download; 1 shared OPFS cache file)
```

### 1.1 The Problems with the Current Implementation

1. **Third-Party Dependency & Failure Domain (`wsrv.nl`)**:
   - `generateImageUrl` in `src/utils.ts` prepends `https://wsrv.nl?url=https://` to every image URL.
   - If `wsrv.nl` experiences downtime, latency spikes, rate-limiting, or DNS failures, thumbnail rendering breaks completely across the app.
   - User thumbnail requests leak IP and listening activity to an external proxy server, violating ytify's zero-telemetry and local-first invariants.

2. **Unnecessary Proxying of Google Image Infrastructure**:
   - Google User Content CDNs (`yt3.googleusercontent.com`, `lh3.googleusercontent.com`) natively support arbitrary image dimensioning (`=w<width>-h<height>`, `=s<size>`), cropping (`-c`), and next-generation image encoding.
   - Specifically, Google's Image Manager parameter **`-ra`** (Request AVIF) instructs Google's edge cache to encode and serve images directly as `image/avif`.
   - YouTube video thumbnails on `i.ytimg.com` already serve WebP (`/vi_webp/<id>/<res>default.webp`) and JPEG (`/vi/<id>/<res>default.jpg`) natively without proxying. Modern CSS (`object-fit: cover`) already handles responsive square aspect ratios in the UI.

3. **Strict CORS & `Referer` Header Issues on Direct CDN Requests**:
   - `src/components/MediaPartials/MediaArtwork.tsx` currently sets `crossorigin="anonymous"` on `<img>`. When `wsrv.nl` (which injected `Access-Control-Allow-Origin: *`) is removed, `i.ytimg.com/vi_webp/...` returns **no `Access-Control-Allow-Origin` header**, causing strict CORS validation failures that break image rendering.
   - Without an explicit `no-referrer` policy, browsers send the app's `Origin`/`Referer` header to `lh3.googleusercontent.com`, `yt3.googleusercontent.com`, and `i.ytimg.com`, which can trigger CDN restrictions compared to opening image URLs directly in a tab.
   - Programmatic consumers (`extractColorFromImage.ts` canvas `getImageData()` and `audioCache.ts` `fetch()`) still require `Access-Control-Allow-Origin: *`, meaning they need CORS-enabled endpoints (Google CDN `-ra` or `i.ytimg.com/vi/.../*.jpg`, not `/vi_webp/.../*.webp`).

4. **Track Album Thumbnail Omission & Redundant Image Duplication**:
   - When tracks are fetched via album view (`getAlbum.ts`) or artist top songs (`getArtist.ts`), the backend extracts album artwork for the parent entity, but omits `img` on the child track items.
   - When tracks are played (`playback.ts`), color-extracted (`theme.ts`), or cached for offline play (`audioCache.ts`), the code calls `generateImageUrl(data.id, ...)`, passing the video ID instead of `data.img || data.id`.
   - **Consequences**:
     - Tracks display low-resolution, 16:9 letterboxed/cropped video frames instead of official square album covers.
     - 15 tracks under the same album have 15 different video IDs. Each track triggers a separate image download and creates a separate `.thumb` file in OPFS.
     - With shared album art (`img`), all 15 tracks share a single identical URL. The browser downloads the artwork once (~9 KB AVIF) and reuses it from HTTP cache. OPFS offline storage saves disk space by caching the album artwork once.

---

## 2. Technical Verification of Direct CDNs (`-ra` & CORS Headers)

Direct requests to Google User Content and YouTube CDNs were verified against live endpoints with `Origin: https://ytify.pp.ua` and `Referer: https://ytify.pp.ua/`:

| Endpoint & Parameters                                       | HTTP Status | Content-Type | `Access-Control-Allow-Origin` | Notes                                                                             |
| :---------------------------------------------------------- | :---------: | :----------: | :---------------------------: | :-------------------------------------------------------------------------------- |
| `yt3.googleusercontent.com/<id>=w180-h180-ra`               |  `200 OK`   | `image/avif` |              `*`              | List/grid album artwork (`mq`, ~9.1 KB)                                           |
| `yt3.googleusercontent.com/<id>=w720-h720-ra`               |  `200 OK`   | `image/avif` |              `*`              | Full player / lockscreen artwork (`maxres`, ~89 KB)                               |
| `yt3.googleusercontent.com/<id>=s180-c-k-c0x00ffffff-no-ra` |  `200 OK`   | `image/avif` |              `*`              | Channel/artist avatar                                                             |
| `lh3.googleusercontent.com/<id>=w180-h180-ra`               |  `200 OK`   | `image/avif` |              `*`              | Interchangeable host, same AVIF & CORS support                                    |
| `i.ytimg.com/vi_webp/<id>/mqdefault.webp`                   |  `200 OK`   | `image/webp` |     **`null` (missing!)**     | Works in plain `<img>` (no `crossorigin`), **fails** CORS/fetch/canvas            |
| `i.ytimg.com/vi_webp/<id>/maxresdefault.webp`               |  `200 OK`   | `image/webp` |     **`null` (missing!)**     | Works in plain `<img>` (no `crossorigin`), **fails** CORS/fetch/canvas            |
| `i.ytimg.com/vi/<id>/mqdefault.jpg`                         |  `200 OK`   | `image/jpeg` |              `*`              | Full CORS support for canvas color extraction, OPFS `fetch()`, & `<video poster>` |

**Key Takeaway**:

- Plain `<img>` elements MUST NOT have `crossorigin="anonymous"`, allowing `i.ytimg.com/vi_webp/...` to render without CORS errors.
- Any caller requiring CORS (`extractColorFromImage.ts`, `audioCache.ts`, and `<video crossorigin="anonymous" poster=...>`) MUST use `yt3.googleusercontent.com/...-ra` (when `img` exists) or `i.ytimg.com/vi/<id>/<res>default.jpg` (when only a video ID exists).

---

## 3. Detailed Architectural Specifications

### 3.1 `no-referrer` Policy & `crossorigin` Removal

#### 1. Document-Level Policy (`index.html`)

Add the referrer meta tag inside `<head>`:

```html
<meta name="referrer" content="no-referrer" />
```

This prevents browsers from sending the `Referer` header across all image tags, CSS background URLs (`--player-bg`), `<video poster>`, `new Image()`, and `fetch()` calls, matching direct-tab behavior.

#### 2. Element-Level Policy & `crossorigin` Cleanup

- **Strip `crossorigin="anonymous"`** from `src/components/MediaPartials/MediaArtwork.tsx`.
- **Add `referrerpolicy="no-referrer"`** to every `<img>` tag across the UI:
  - `src/components/ListItem.tsx`
  - `src/components/StreamItem.tsx`
  - `src/components/MediaPartials/MediaArtwork.tsx`
  - `src/features/List/index.tsx`
- **Programmatic Loaders**:
  - `src/modules/extractColorFromImage.ts`: Set `canvasImg.referrerPolicy = "no-referrer"` alongside `canvasImg.crossOrigin = "anonymous"`.
  - `src/modules/audioCache.ts`: Pass `{ referrerPolicy: "no-referrer" }` in `fetch(url, { referrerPolicy: "no-referrer" })`.
- **Video Player (`src/features/Player/Video.tsx`)**:
  - `<video>` retains `crossorigin="anonymous"` only if required for cross-origin `<track>` subtitle fetching; therefore its `poster` attribute MUST use a CORS-enabled URL (`playerStore.stream.img` or `i.ytimg.com/vi/<id>/mqdefault.jpg`) rather than `/vi_webp/...` so the poster does not trigger a CORS error.

---

### 3.2 Direct Image URL Generation (`src/utils.ts`)

Retire `wsrv.nl` entirely from `generateImageUrl` in `src/utils.ts`.

#### Logic Specification:

1. **Sanitize ID**:
   - Empty or `maxresdefault`: return `""`.
   - Strip leading slash if 11-char video ID (e.g., `"/dQw4w9WgXcQ"` -> `"dQw4w9WgXcQ"`).
2. **Google User Content (Album covers, Artist avatars, Channel avatars)**:
   - Condition: `cleanId.startsWith("/")`
   - Target CDN: `https://yt3.googleusercontent.com${cleanId}`
   - Resolution map:
     - `res === "mq"` -> size `180`
     - `res === "maxres"` or `res === "720"` -> size `720`
     - default / `res === "hq"` / `res === ""` -> size `360`
   - Music / Album art: `=w${size}-h${size}-ra`
   - Channel / User avatar (`!music`): `=s${size}-c-k-c0x00ffffff-no-ra`
3. **YouTube Video Thumbnails (11-character video IDs)**:
   - Condition: `!cleanId.startsWith("/")`
   - Normalize `res === "720"` -> `"maxres"`, fallback `"mq"`.
   - Standard `<img>` rendering (`!cors`): `https://i.ytimg.com/vi_webp/${cleanId}/${r}default.webp`
   - CORS-required contexts (`cors: true`, e.g. canvas extraction, OPFS fetch, `<video poster>`): `https://i.ytimg.com/vi/${cleanId}/${r}default.jpg`
   - Aspect ratio: CSS `object-fit: cover` handles square cropping natively; no proxy-level cropping required.

```typescript
export function generateImageUrl(
  id: string,
  res: string,
  music?: boolean,
  cors?: boolean,
): string {
  if (!id || id.includes("maxresdefault")) return "";
  const cleanId =
    id.startsWith("/") && /^\/[a-zA-Z0-9_-]{11}$/.test(id) ? id.slice(1) : id;

  if (cleanId.startsWith("/")) {
    const s =
      res === "mq"
        ? "180"
        : res === "maxres" || res === "720"
          ? "720"
          : res || "360";
    if (music) {
      return `https://yt3.googleusercontent.com${cleanId}=w${s}-h${s}-ra`;
    }
    return `https://yt3.googleusercontent.com${cleanId}=s${s}-c-k-c0x00ffffff-no-ra`;
  }

  const r = res === "720" ? "maxres" : res || "mq";
  return cors
    ? `https://i.ytimg.com/vi/${cleanId}/${r}default.jpg`
    : `https://i.ytimg.com/vi_webp/${cleanId}/${r}default.webp`;
}
```

---

### 3.3 Backend Track Hydration: Attaching Real Album Artwork

Ensure that every track originating from an album, artist discography, or playlist inherits its actual album thumbnail.

#### 1. Album Endpoint (`src/backend/getAlbum.ts`)

- In `getAlbum`, extract `const albumImg = formatThumbnailId(getThumbnail(thumbnails))`.
- Update `mapAlbumTrack` to attach `img: albumImg || undefined`:
  ```typescript
  return {
    id: videoId,
    title: musicItem.title || "",
    author: itemAuthor,
    authorId: itemAuthorId,
    duration: formatDuration(musicItem.duration?.text),
    albumId: id,
    albumTitle: name,
    img: albumImg || undefined,
    type: "song" as const,
    subtext: name,
  };
  ```

#### 2. Artist Endpoint (`src/backend/getArtist.ts`)

- In `artist.sections`, top songs are mapped from `YTNodes.MusicResponsiveListItem`.
- Extract `img: formatThumbnailId(getThumbnail(musicItem.thumbnail || [])) || undefined`.

#### 3. Playlist Endpoint (`src/backend/getPlaylist.ts`)

- For `MusicResponsiveListItem`, extract:
  - `img: formatThumbnailId(song.thumbnail?.contents?.[0]?.url) || undefined`
  - `albumId: song.album?.id || undefined`
  - `albumTitle: song.album?.name || undefined`

#### 4. Song Data & Catalog Resolution (`getSongData.ts`, `getCatalog.ts`)

- Maintain existing square thumbnail extraction (`isSquareThumbnail(rawThumb) ? rawThumb : undefined`) and dataset album metadata hydration (`albumMeta.thumbnailId`).

---

### 3.4 Frontend Critical Path: Prioritizing `data.img` over `data.id`

Ensure that the player, media session, theme extractor, and offline cache prioritize the album thumbnail (`data.img`) before falling back to the video ID (`data.id`).

#### 1. Playback & MediaSession (`src/modules/playback.ts`)

- Change line 116:
  ```typescript
  // Before:
  let img = generateImageUrl(data.id, "maxres", music);
  // After:
  let img = generateImageUrl(data.img || data.id, "maxres", music);
  ```
- Result: Player background artwork, mini-player artwork, and OS MediaSession lockscreen artwork display high-res pristine 1:1 album art in AVIF.

#### 2. Dynamic Palette Extraction (`src/modules/theme.ts` & `extractColorFromImage.ts`)

- Change line 75 in `src/modules/theme.ts` to prioritize `stream.img` and pass `cors = true`:
  ```typescript
  // Before:
  .then((e) => e(generateImageUrl(stream.id, "mq"), true))
  // After:
  .then((e) => e(generateImageUrl(stream.img || stream.id, "mq", Boolean(playerStore.isMusic), true), true))
  ```
- In `src/modules/extractColorFromImage.ts`, set `canvasImg.referrerPolicy = "no-referrer"` and `canvasImg.crossOrigin = "anonymous"`.
- Result: Theme color accents are computed from real album artwork (or CORS-safe `.jpg` for video items) without canvas taint or CORS errors.

#### 3. Video Poster (`src/features/Player/Video.tsx`)

- Change line 86 to prioritize `playerStore.stream.img` and pass `cors = true`:
  ```tsx
  poster={generateImageUrl(
    playerStore.stream.img || playerStore.stream.id,
    "mq",
    Boolean(playerStore.isMusic),
    true,
  )}
  ```

#### 4. StreamItem Fallback Cascade (`src/components/StreamItem.tsx`)

- StreamItem initializes with `setImage(generateImageUrl(data.img || data.id, "mq", music))`.
- Update error handler to remove obsolete `wsrv.nl` check and pass `data.img` to `getCachedThumbnailUrl`:
  ```typescript
  function handleThumbnailError() {
    getCachedThumbnailUrl(data.id, music, data.img).then((cached) => {
      if (cached) {
        setImage(cached);
        parent.classList.remove("ravel");
        return;
      }
      const src = getImage();
      // 1. If custom data.img failed, fall back to video's direct webp thumbnail
      if (data.img && src.includes(data.img) && data.id) {
        setImage(generateImageUrl(data.id, "mq", music));
        return;
      }
      // 2. If webp failed, fall back to jpg
      if (src.includes("vi_webp")) {
        setImage(src.replace(".webp", ".jpg").replace("vi_webp", "vi"));
        return;
      }
      // 3. Fallback to logo
      setImage("/logo192.png");
      parent.classList.remove("ravel");
    });
  }
  ```

---

### 3.5 Offline OPFS Audio Cache: Artwork Deduplication

Multiple tracks under the same album share identical album art. Caching by artwork identifier prevents storing redundant copies of the same image.

#### 1. Artwork Key Generation (`src/modules/audioCache.ts`)

- When `img` is present and starts with `/`:
  - Compute a safe file name: `art_${img.replace(/[^a-zA-Z0-9_-]/g, "_")}.thumb`.
- For items without `img` (generic YouTube videos):
  - Continue using `${id}${music ? ".sq" : ""}.thumb`.

#### 2. Deduplicated CORS-Safe Cache Function:

```typescript
async function cacheTrackThumbnail(
  id: string,
  music?: boolean,
  img?: string,
): Promise<boolean> {
  if (!id || config.cachingMode === "off") return false;

  const targetFile =
    img && img.startsWith("/")
      ? `art_${img.replace(/[^a-zA-Z0-9_-]/g, "_")}.thumb`
      : thumbFileName(id, music);

  // If album art is already cached by a previous track from this album, skip network fetch
  if (await isFileCached(targetFile)) return true;

  const candidates = [
    generateImageUrl(img || id, "maxres", music, true),
    generateImageUrl(img || id, "hq", music, true),
    generateImageUrl(img || id, "mq", music, true),
  ];

  // Fetch with { referrerPolicy: "no-referrer" } and save to OPFS
  ...
}
```

- Note: Passing `cors = true` ensures `cacheTrackThumbnail` fetches `i.ytimg.com/vi/<id>/*.jpg` (which sends `ACAO: *`) instead of `/vi_webp/` (which lacks CORS headers), while album art (`img` starting with `/`) fetches `yt3.googleusercontent.com/...-ra` directly in AVIF!
- Set fallback MIME type in `getCachedThumbnailUrl` safely (or store actual `res.headers.get("content-type")` / let `new Blob` or `file` work cleanly, noting AVIF/JPEG/WebP support in modern browsers).

#### 3. Retrieval (`getCachedThumbnailUrl`):

- Accepts `(id: string, music?: boolean, img?: string)`.
- If `img && img.startsWith("/")`, check `art_${safeImg}.thumb` first.
- Fall back to `${id}.sq.thumb` or `${id}.thumb` for backwards compatibility.
- Note on eviction: Only delete `art_*.thumb` if no other cached track references the same artwork, or retain shared artwork until cache clear / reference count hits 0.

---

## 4. Test & Verification Plan

### 4.1 Unit Tests (`scripts/utils.test.ts`)

- Update `generateImageUrl` tests:
  - Video ID with `mq` (`cors` false): `https://i.ytimg.com/vi_webp/<id>/mqdefault.webp`.
  - Video ID with `mq` (`cors` true): `https://i.ytimg.com/vi/<id>/mqdefault.jpg`.
  - Video ID with `maxres`: `https://i.ytimg.com/vi_webp/<id>/maxresdefault.webp`.
  - Album image ID (`/abc/def`, `music: true`): `https://yt3.googleusercontent.com/abc/def=w180-h180-ra`.
  - Album image ID (`/abc/def`, `res: "maxres"`, `music: true`): `https://yt3.googleusercontent.com/abc/def=w720-h720-ra`.
  - Channel avatar (`/ytc/avatar`, `music: false`): `https://yt3.googleusercontent.com/ytc/avatar=s180-c-k-c0x00ffffff-no-ra`.
  - Assert `wsrv.nl` never appears in any generated URL.

### 4.2 Production Build & Budget Verification

- Run `bun test scripts/` (100% pass).
- Run `bun run tsc --noEmit` (clean compilation).
- Run `bun run build` (verify initial JS entry <= 23.5 KB gzipped and total bundle < 200 KB).

---

## 5. Implementation Phases & Task Checklist

```markdown
- [x] Phase 1: Referrer Policy, CORS Cleanup & Direct AVIF CDN
  - [x] Add `<meta name="referrer" content="no-referrer" />` to `index.html`
  - [x] Remove `crossorigin="anonymous"` from `src/components/MediaPartials/MediaArtwork.tsx`
  - [x] Add `referrerpolicy="no-referrer"` to all `<img>` tags (`ListItem.tsx`, `StreamItem.tsx`, `MediaArtwork.tsx`, `features/List/index.tsx`)
  - [x] Update `generateImageUrl` in `src/utils.ts` to retire `wsrv.nl`, emit `-ra` AVIF URLs for Google CDN, and support `cors` flag for `i.ytimg.com`
  - [x] Update unit tests in `scripts/utils.test.ts`
  - [x] Update `StreamItem.tsx` error fallback to eliminate `wsrv.nl` references

- [x] Phase 2: Attach Album Cover Art Across Backend Endpoints
  - [x] Set `img: albumImg` on tracks in `src/backend/getAlbum.ts`
  - [x] Set `img` on artist top songs in `src/backend/getArtist.ts`
  - [x] Set `img`, `albumId`, and `albumTitle` on playlist songs in `src/backend/getPlaylist.ts`

- [x] Phase 3: Update Playback, Theme, Video Poster & Offline Cache
  - [x] Update `src/modules/playback.ts` to use `data.img || data.id`
  - [x] Update `src/modules/theme.ts` and `src/modules/extractColorFromImage.ts` to prioritize `stream.img`, set `referrerPolicy = "no-referrer"`, and pass `cors = true`
  - [x] Update `src/features/Player/Video.tsx` poster to prioritize `stream.img` and pass `cors = true`
  - [x] Update `src/modules/audioCache.ts` for shared album artwork deduplication (`art_<key>.thumb`), `referrerPolicy: "no-referrer"`, and `cors = true`

- [x] Phase 4: Verification & Documentation
  - [x] Run test suite (`bun test scripts/`)
  - [x] Run type checking (`bun run tsc --noEmit`)
  - [x] Run production build (`bun run build`)
  - [x] Update `docs/systems/technologies.md` and `docs/systems/offline-opfs.md` to remove `wsrv.nl`
```
