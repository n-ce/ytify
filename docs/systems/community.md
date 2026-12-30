# Community Listening & Fallback Streaming Credits

## Purpose

Community Listening lets ytify clients share verified, proxied Invidious stream extractions so other listeners can play audio and video items without hitting Invidious again. In return, contributors earn **ytify fallback streaming credits** that unlock the RapidAPI-backed fallback edge function (`/s/:id`) when all public Invidious instances fail.

Key invariants:

- **Zero IP tracking**: No IP allowlists, banlists, cooldowns, or `x-forwarded-for` logging. Identity is strictly a random client-generated 48-hex token (`community_token`) hashed with SHA-256 on the edge.
- **Audio & video lossless stubs**: Both audio and video `adaptiveFormats` are diff-compressed into compact query-string stubs (legacy object stubs remain readable).
- **No fallback or custom-instance pollution**: Fallback responses (`proxy: ""`) and custom Invidious instances (`config.invidiousInstance`) are strictly excluded from submissions, lookups, and hosted fallback.
- **No overwrite of active entries**: `POST /api/community` refuses to overwrite an already-active `s:<id>` blob.

---

## Component Map

| Area                       | File                                  | Responsibility                                                                                                         |
| :------------------------- | :------------------------------------ | :--------------------------------------------------------------------------------------------------------------------- |
| Client module              | `src/modules/community.ts`            | Token generation (`community_token`), O(1) index, query-string stub compression/expansion, `GET`/`POST /api/community` |
| Playback lookup & fallback | `src/modules/getStreamData.ts`        | Checks Community cache first (direct lookup on cold start too); sends `X-Community-Token` only to `/s/:id`             |
| Submission trigger         | `src/store.ts` (`audio.onplaying`)    | Fires best-effort `submitCommunityStream` only after proxied playback succeeds and `communityShare` is enabled         |
| UI                         | `src/features/Discover/Community.tsx` | Unified inline `<select>` selector (formats + metadata views) rendering matching streams directly underneath           |
| Settings toggle            | `src/features/Settings/index.tsx`     | Opt-out switch bound to `store.config.communityShare` (default `true`)                                                 |
| Community edge fn          | `netlify/edge-functions/community.ts` | `/api/community` — serves `streams-v3`, `s:<id>`, `credits-v1`, HMAC voucher, migrates `streams-v2`/`streams-v1`       |
| Fallback edge fn           | `netlify/edge-functions/stream.ts`    | `/s/:id` — credit-gated RapidAPI fallback + fail-open `di.scover.workers.dev/related` enrichment                       |
| Tests                      | `scripts/community.test.ts`           | Stub roundtrips, legacy object compat, expiry math, and `streams-v3` `validateSubmission` hardening                    |

---

## Storage Layout (Netlify Blobs)

### Store: `community-listening` (`consistency: "eventual"`)

| Key                         | Shape                          | Purpose                                                                                                |
| :-------------------------- | :----------------------------- | :----------------------------------------------------------------------------------------------------- |
| `streams-v3`                | `Record<string, StreamMetaV3>` | Lightweight index including `genre`, `viewCount`, `likeCount`, `published`, `authorVerified`, `aiMade` |
| `s:<id>`                    | `StoredStreamEntry`            | Per-video blob containing `proxy`, metadata, and diff-compressed `stub` (O(1) read on playback)        |
| `credits-v1`                | `Record<string, number>`       | Maps `contributorId` (24-hex SHA-256 prefix) → remaining fallback streaming credits                    |
| `streams-v2` / `streams-v1` | _(legacy)_                     | Auto-migrated into `streams-v3` (+ `s:<id>` for v1) and deleted on first access                        |

### Store: `rapidapi`

| Key    | Shape                                                      | Purpose                                        |
| :----- | :--------------------------------------------------------- | :--------------------------------------------- |
| `data` | `{ keys: Array<{ remaining: number; resetsat: number }> }` | RapidAPI key quota/reset rotation for `/s/:id` |

---

## Endpoint Contracts

### `GET /api/community`

- **No `id` param**: returns `{ items, credits?, voucher? }` from `streams-v3` sorted by `submittedAt` desc.
  - `Cache-Control: no-store` when `X-Community-Token` is sent, otherwise `public, max-age=30`.
- **With `?id=<11-char-id>`**: single O(1) read of `s:<id>`. Strips `contributor`.
  - Returns `400` on invalid ID format, `404` (`no-store`) if missing or expired.
  - `Cache-Control: public, max-age=<remainingSec>, s-maxage=<min(remainingSec, 900)>`.

### `POST /api/community`

- Validates:
  - 11-char YouTube ID (`YOUTUBE_ID_RE`)
  - Allowlisted HTTPS `proxy` host (`ALLOWED_PROXY_HOSTS` — keep aligned with `INSTANCES` in `src/modules/getStreamData.ts`), normalized to origin
  - `stub.base` on `*.googlevideo.com` or matching `proxy` origin
  - Query-string or object-encoded `stub.common` / `format.d`, ≥ 1 `audio/*` format, future `expiresAt` (capped at 6 hours)
- Refuses to overwrite an already-active `s:<id>` (returns `200 { ok: true, id, duplicate: true, credits?, voucher? }`).
- Writes `s:<id>`, updates `streams-v3`, deletes expired blobs, and increments `credits-v1[contributorId]` by `+1`.

### `GET /s/:id`

- **Non-JSON `Accept`**: redirects to `/?s=<id>` without touching Blobs or RapidAPI.
- **JSON `Accept`**:
  - Requires valid 11-char `id` and 48-hex `X-Community-Token` with `credits-v1[contributorId] > 0` (`404` `no-store` otherwise).
  - Fetches RapidAPI `/dl` in parallel with `di.scover.workers.dev/related?id=<id>&limit=15` (1.5s fail-open timeout) to populate `recommendedVideos`.
  - Decrements 1 credit on success.

## Discover UI

[Community.tsx](file:///C:/Users/Animesh/Documents/ytify/src/features/Discover/Community.tsx) uses a **single inline `<select>` selector** (`Songs (ATV)`, `Videos`, `Long videos (20-60m)`, `Very long videos (60m+)`, `Music Videos`, `Talks & Podcasts`, `Most Played`, `Hidden Gems`, `Verified Channels`, `Non-AI`) with live counts and renders the matching `StreamItem` list directly underneath — no virtual playlist cards or jumps to the `List` view.
