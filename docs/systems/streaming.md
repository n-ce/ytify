# Audio Streaming Specification

## Purpose

Provide resilient, high-quality audio streaming from YouTube and YouTube Music with minimal buffering across a zero-IP-tracking failover chain: local OPFS → `streamCache` → Community Listening → public Invidious pool → credit-gated RapidAPI fallback (`/s/:id`).

---

## Failover Chain & Diagnostic Trail

[playback.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/playback.ts) displays a live stage trail in `store.player.status` (e.g. `CS |> IV (IV1 |> IV2) |> YF` / `FS` for JioSaavn alternate):

1. **OPFS cache** (`<id>.opus`, unless `config.cachingMode === "off"`).
2. **`streamCache`** (`localStorage` `streamData_<id>`, checked against earliest URL expiry).
3. **Community Listening** (`CS`): `GET /api/community?id=<id>` (skipped if a custom `invidiousInstance` is configured).
4. **Public Invidious pool** (`IV1..IV5`): tries current working proxy first, then shuffled non-excluded instances (or only `config.invidiousInstance` when set).
5. **Emergency fallback** (`YF`): `GET /s/:id` with `Accept: application/json` and `X-Community-Token` (skipped when custom `invidiousInstance` is set).

---

## Requirements

### REQ-AS-001: Quality Selection & Format Negotiation

- **Tiers**: `worst`, `low`, `medium` (default), `high`, persisted in `config.quality`.
- Filters `adaptiveFormats` by bitrate, prioritizing Opus in WebM containers.

### REQ-AS-002: Fallback Streaming via Netlify Edge (`/s/:id`)

Implemented in [stream.ts](file:///C:/Users/Animesh/Documents/ytify/netlify/edge-functions/stream.ts):

- **HTML / non-JSON requests**: Redirect to `/?s=<id>` without touching Netlify Blobs or RapidAPI.
- **JSON requests (`Accept: application/json`)**:
  - Validates 11-char ID and 48-hex `X-Community-Token` with `credits-v1[contributorId] > 0` in Netlify Blobs (`community-listening`). Returns `404` (`no-store`) otherwise.
  - **Zero IP tracking**: No IP allowlists, cooldowns, or violation counters.
  - Selects the RapidAPI key with the most remaining quota from Netlify Blobs (`rapidapi/data`), updates `x-ratelimit-requests-remaining` / `reset`, and decrements 1 community credit on success.
  - In parallel (1.5s fail-open timeout), fetches 1-hop related streams from `https://di.scover.workers.dev/related?id=<id>&limit=15` to populate `recommendedVideos` (since RapidAPI `/dl` omits them).
  - Returns `proxy: ""` so fallback extractions are never re-submitted to Community Listening or echoed back to `/related`.

### REQ-AS-003: Alternate Song Lookup (`fast-saavn`)

- [jioSaavn.ts](file:///C:/Users/Animesh/Documents/ytify/src/modules/jioSaavn.ts) (`FS` stage) offers optional alternate AAC/MP4 lookup via `https://fast-saavn-nine.vercel.app/api` → `aac.saavncdn.com` for song tracks.

---

## Completeness Criteria

| Criterion                                             | Status |
| :---------------------------------------------------- | :----- |
| Quality tiers (Opus/WebM prioritized)                 | ✅     |
| Live stream stage trail (`CS`, `IV`, `YF`, `FS`)      | ✅     |
| Community cache lookup before Invidious               | ✅     |
| Credit-gated `/s/:id` RapidAPI fallback (zero IP)     | ✅     |
| Parallel fail-open `recommendedVideos` enrichment     | ✅     |
| Custom Invidious privacy bypass (skips CS & `/s/:id`) | ✅     |

## Related Files

- `src/modules/getStreamData.ts` — Failover orchestration
- `src/modules/playback.ts` — Player pipeline & `pushStreamStage` trail
- `src/modules/community.ts` — Community client & token management
- `src/modules/audioCache.ts` — OPFS audio cache & `streamCache`
- `src/modules/jioSaavn.ts` — Optional `fast-saavn` lookup
- `netlify/edge-functions/stream.ts` — `/s/:id` credit-gated fallback
- `docs/systems/community.md` — Submission validation & credit rules
