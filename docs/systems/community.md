# Community Listening & Fallback Credits

> Shared Invidious extraction cache and token-gated fallback streaming economy with zero IP tracking.

## Overview

Community Listening lets ytify clients share verified, proxied Invidious stream extractions so other listeners can play audio and video items without hitting Invidious again. In return, contributors earn **ytify fallback streaming credits** that unlock the RapidAPI-backed fallback edge function (`/s/:id`) when all public Invidious instances fail.

Key invariants:
- **Zero IP tracking**: No IP allowlists, banlists, cooldowns, or `x-forwarded-for` logging. Identity is strictly a random client-generated token hashed with SHA-256 on the edge.
- **Audio & video lossless stubs**: Both audio and video `adaptiveFormats` are diff-compressed into the same stub. Variants such as `drc=1`, `xtags`, dubbed audio tracks, `resolution`, and `quality` are preserved losslessly.
- **No fallback pollution**: Fallback responses (`proxy: ""`) are strictly excluded from Community submissions so paid fallback extractions never get re-shared into the cache.

---

## Component Map

| Area | File | Responsibility |
| --- | --- | --- |
| Client module | `src/modules/community.ts` | Token generation, in-memory O(1) index, diff-compression/expansion, expiry calculation, `GET`/`POST /api/community` |
| Playback lookup & fallback | `src/modules/getStreamData.ts` | Checks Community cache first; sends `X-Community-Token` only to `/s/:id` (never to third-party Invidious instances) |
| Submission trigger | `src/store.ts` (`audio.onplaying`) | Fires best-effort `submitCommunityStream` only after proxied playback succeeds and `communityShare` is enabled |
| UI | `src/features/Search/Community.tsx` | Displays active streams with client-side filter (`Songs` / `Videos` / `Very long videos`) and `ytify fallback streaming credits` |
| Settings toggle | `src/features/Settings/index.tsx` | Opt-out switch bound to `store.config.communityShare` (default `true` in `src/config.ts`) |
| Community edge fn | `netlify/edge-functions/community.ts` | `/api/community` — serves `streams-v2`, `s:<id>`, `credits-v1`, HMAC voucher, and one-time `streams-v1` migration |
| Fallback edge fn | `netlify/edge-functions/stream.ts` | `/s/:id` — credit-gated RapidAPI fallback with key rotation and credit decrement |
| Tests | `scripts/community.test.ts` | Unit tests for stub roundtrips, video metadata, `clen` dedup, `xtags`, and expiry math |

---

## Identity & Token Format

- On first use, `getContributorToken()` generates **24 random bytes** encoded as a **48-character lowercase hex string** (`crypto.getRandomValues`) and stores it in `localStorage` under `community_token`.
- Requests to `/api/community` and `/s/:id` send the token in the `X-Community-Token` header.
- Both edge functions derive the same anonymous `contributorId`:
  ```ts
  const contributorId = (await sha256Hex(token)).slice(0, 24);
  ```
- Raw tokens are never stored server-side. `contributor` IDs are stripped from all public `GET` responses.
- `GET /api/community` and `POST /api/community` also return an optional HMAC-SHA256 `voucher` (`<contributorId>:<credits>.<sigHex>`) when `COMMUNITY_HMAC_SECRET` is configured.

---

## Storage Layout (Netlify Blobs)

### Store: `community-listening` (`consistency: "eventual"`)

| Key | Shape | Purpose |
| --- | --- | --- |
| `streams-v2` | `Record<string, StreamMeta>` | Lightweight metadata index (no stubs) powering `GET /api/community` in a single read |
| `s:<id>` | `StoredStreamEntry` | Per-video blob containing `proxy`, metadata, and the diff-compressed `stub` (O(1) read on playback) |
| `credits-v1` | `Record<string, number>` | Maps `contributorId` -> remaining fallback streaming credits |
| `streams-v1` *(legacy)* | `Record<string, StoredStreamEntry>` | Monolithic v1 blob; automatically migrated into `streams-v2` + `s:<id>` and deleted on first access |

### Store: `rapidapi`

| Key | Shape | Purpose |
| --- | --- | --- |
| `data` | `{ keys: Array<{ remaining: number; resetsat: number }> }` | RapidAPI key quota/reset tracking for key selection in `/s/:id` |

### Pruning & One-Time Migration

- `loadStreamsOrMigrate` runs **only when `streams-v2` does not exist yet**. It filters active entries from `streams-v1` (`expiresAt > nowSec && stub?.base`), writes each to `s:<id>`, writes `streams-v2`, and deletes `streams-v1`.
- On `GET /api/community` and `POST /api/community`, expired entries are pruned from `streams-v2` and their corresponding `s:<id>` blobs are deleted best-effort.

---

## Lossless Stub Compression

`compressAudioFormats()` / `expandAudioFormats()` in `src/modules/community.ts` diff-compress all `audio/*` and `video/*` formats that share the same HTTPS `origin + pathname`:

```json
{
  "base": "https://rr1---sn-example.googlevideo.com/videoplayback",
  "common": { "expire": "...", "pot": "...", "lsig": "...", "lsparams": "..." },
  "formats": [
    {
      "type": "audio/webm; codecs=\"opus\"",
      "bitrate": "153301",
      "encoding": "opus",
      "d": { "itag": "251", "clen": "3180788", "dur": "176.741", "lmt": "...", "sig": "..." }
    },
    {
      "type": "video/mp4; codecs=\"avc1.42001E\"",
      "bitrate": "500000",
      "resolution": "360p",
      "quality": "medium",
      "d": { "itag": "18", "clen": "5000000", "dur": "176.741", "lmt": "...", "sig": "..." }
    }
  ]
}
```

- Shared query parameters (including large tokens like `pot`, `lsig`, `lsparams`) are stored once in `common`.
- `clen` is omitted from the outer format object when it already matches the URL's `clen` (`d.clen ?? common.clen`) and restored on expand.
- `resolution` and `quality` are stored when non-empty for video playback (`src/features/Player/Video.tsx`).
- `extractStreamExpiry()` takes the earliest `expire` query param across all included formats minus a 10-minute safety buffer, capped at **6 hours** (fallback: **3 hours**).

---

## End-to-End Flow

```mermaid
flowchart TD
    Play["Play stream id"] --> CacheCheck{"In communityIndex?"}
    CacheCheck -->|Yes| GetStub["GET /api/community?id=id (reads s:id)"]
    GetStub -->|Hit| Expand["Expand stub and play"]
    GetStub -->|Miss or expired| Inv["Try Invidious instances (no token)"]
    CacheCheck -->|No| Inv
    Inv -->|Success| OnPlaying["audio.onplaying"]
    OnPlaying -->|communityShare and proxied| Post["POST /api/community (writes s:id and streams-v2)"]
    Post -->|New or refreshed id| Earn["credits-v1 += 1"]
    Inv -->|All fail| Fallback["GET /s/id with X-Community-Token"]
    Fallback --> Verify{"Token valid and credits > 0?"}
    Verify -->|No| FourOhFour["404 (no-store)"]
    Verify -->|Yes| Rapid["RapidAPI key rotation"]
    Rapid -->|Valid adaptiveFormats| Spend["credits-v1 -= 1, return proxy='' (no-store)"]
    Spend --> NoShare["Excluded from Community submissions"]
```

---

## Endpoint Contracts

### `GET /api/community`
- **No `id` query param**: returns `{ items, credits?, voucher? }` from `streams-v2` (sorted by `submittedAt` desc).
  - `Cache-Control: no-store` when `X-Community-Token` is present, otherwise `public, max-age=30`.
- **With `?id=<id>`**: single O(1) read of `s:<id>`. Strips `contributor`.
  - Returns `404` if missing or expired.
  - `Cache-Control: public, max-age=60`.

### `POST /api/community`
- Validates HTTPS `proxy` and `stub.base`, non-`nd:` `id` (<= 32 chars), future `expiresAt` (capped at 6 hours), and at least one `audio/*` format (alongside any `video/*` formats).
- Writes `s:<id>`, updates `streams-v2`, deletes pruned `s:<id>` blobs.
- Increments `credits-v1[contributorId]` by `+1` only when the stream ID was not already active in `streams-v2`.

### `GET /s/:id`
- **Non-JSON `Accept`**: redirects to `/?s=<id>` without touching Netlify Blobs or RapidAPI.
- **JSON `Accept`**:
  - Validates 11-char `id` and `X-Community-Token` (48 lowercase hex chars, `credits-v1[contributorId] > 0`). Returns `404` (`no-store`) otherwise.
  - Selects the best available RapidAPI key from `rapidapi/data` and fetches `yt-api.p.rapidapi.com/dl`.
  - On `102` / `504`: returns `504` with `retryable: true` and `Retry-After: 3` (no credit charged).
  - On success with non-empty `adaptiveFormats`: appends `&fallback` to each URL, decrements `credits-v1[contributorId]` by `1` (clamped at `0`), and returns JSON with `Cache-Control: private, no-store`.

---

## Known Tradeoffs

- **Cold-start users**: Fresh installs have `0` credits until they play at least one audio item successfully through Invidious, so `/s/:id` returns `404` before their first contribution.
- **Eventual consistency**: `credits-v1` is read before the RapidAPI fetch in `/s/:id` and written back afterward. Under heavy concurrent traffic, a credit earned during that 1–3s window could be overwritten by the stale snapshot.
- **Local dev**: `/api/community` and `/s/:id` are Netlify Edge Functions backed by Netlify Blobs and do not have local handlers in `src/backend/`.

---

## Verification

```sh
bun test scripts/community.test.ts
bun lint src/modules/community.ts src/modules/getStreamData.ts netlify/edge-functions/community.ts netlify/edge-functions/stream.ts
bun check
```
