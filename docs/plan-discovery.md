# Plan: Dedicated Discovery Page, `streams-v3`, and Related-Streams Graph

> Status: Draft
> Scope: Community Edge Function (`netlify/edge-functions/community.ts`), Community client module (`src/modules/community.ts`), Search/Library/Discover views, `drawer.discovery` removal, and `relatedStreams` storage decision.

---

## 1. Why We're Doing This

### Current pain points

1. **Overloaded navigation:**
   - **Home** mixes Search, Community, and About/Changelog behind chips.
   - **Library** mixes _your_ data (`Collections`, `SubFeed`, `LocalSearch`) with global **Featured** playlists.
2. **Weak, lossy discovery:**
   - `drawer.discovery` ([setDiscoveries.ts](../src/modules/setDiscoveries.ts)) caps at 256 items, randomly evicts entries, deletes anything in `history`, and throws away the `sourceId → relatedId` edge — keeping only flat `{ id, title, author, duration, authorId, frequency }`.
3. **Under-used Invidious response data:**
   - When playback succeeds, ytify already receives a ~100 KB Invidious `/api/v1/videos/<id>` payload containing `genre`, `viewCount`, `likeCount`, `published`, `authorVerified`, `aiMade`, `keywords`, `captions`, and `recommendedVideos`.
   - Today we discard almost all of it and only have `isTopicAuthor()` (`- Topic`) to distinguish ATV songs from everything else in [Community.tsx](../src/features/Search/Community.tsx) — we can't separate Music Videos from podcasts, talks, or gaming.
4. **Community cache only captures proxied successes:**
   - Paid/fallback responses (`proxy: ""`) and unproxied/direct streams are excluded from Community submissions — which is right for stream stubs, but wastes valuable metadata and related-stream edges.
5. **Security & cache gaps on `/api/community`:**
   - `POST /api/community` currently lacks strict 11-char YouTube ID checks, `proxy`/`stub.base` allowlists, overwrite protection for active `s:<id>` entries, and `TOKEN_HEX_RE` validation before awarding fallback credits.
   - `GET /api/community?id=<id>` uses a hardcoded `max-age=60` even when the stub is valid for hours.

### How this helps

- **One job per top-level view:** **Search** finds, **Discover** explores, **Library** holds _your_ stuff.
- **Better playlists without external datasets:** `genre`, `viewCount`, `likeCount`, `published`, `authorVerified`, `aiMade`, and `lengthSeconds` cover **both** YouTube Music songs and non-music YouTube audio (podcasts, talks, recitations, live sets).
- **Zero extra playback requests:** All metadata comes from the Invidious payload already fetched during playback — never `yt.getInfo` / `yt.music.getInfo`.
- **Smaller local state & initial bundle:** Removing `drawer.discovery` and `setDiscoveries.ts` shrinks `localStorage` and deletes code; lazy-loading `Discover` via `solid-js/lazy` keeps the initial JS entry within the `<= 42 KB` gzipped budget.
- **Strict separation of concerns:** Stream stubs stay tightly validated and credit-gated; metadata/related edges never mint credits and never poison playback.

---

## 2. Target Information Architecture & Flow

| View                             | Responsibility                                                 | Changes                                                                                                       |
| -------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Search** _(renamed from Home)_ | Query YT & YTM directly                                        | Remove Community chip                                                                                         |
| **Discover** _(new lazy route)_  | Explore everything outside your library                        | Houses **Community** playlists, **Recommended for you**, and **Featured** playlists (all opening into `List`) |
| **Library**                      | Strictly _your_ data (`Collections`, `SubFeed`, `LocalSearch`) | Remove Featured chip                                                                                          |

```mermaid
flowchart TD
    Play["Play stream via Invidious"] --> ProxiedOK{"Proxied & onplaying?"}
    ProxiedOK -->|Yes| PostStream["POST /api/community (streams-v3 + s:id)"]
    PostStream --> Credit["+1 fallback credit (strict validation)"]
    Play --> AnyMeta{"Valid metadata/related?"}
    AnyMeta -->|Yes| PostGraph["Phase 2: metadata/graph ingest (0 credits)"]

    OpenDiscover["Open Discover tab (lazy)"] --> FetchV3["GET /api/community (streams-v3)"]
    FetchV3 --> BuildPlaylists["Build virtual playlists client-side"]
    BuildPlaylists --> OpenList["Open any playlist in List"]
    FetchV3 --> Featured["Featured playlists (moved from Library)"]
    FetchV3 --> Recs["Recommended for you (local library match + related IDs)"]
```

---

## 3. `streams-v3` Schema & Migration

### What goes in `streams-v3` (lightweight index — 1 read for Discover)

Keep every entry compact so ~500 entries stay ~145–185 KB uncompressed (~30–40 KB gzipped):

```ts
interface StreamMetaV3 {
  id: string; // strict /^[A-Za-z0-9_-]{11}$/
  title: string; // <= 200 chars
  author: string; // <= 120 chars
  authorId: string; // <= 64 chars
  lengthSeconds: number;
  expiresAt: number;
  submittedAt: number;
  contributor?: string; // stripped on public GET

  // New optional metadata from Invidious (all optional for v2 migration)
  genre?: string; // e.g. "Music", "Education", "Entertainment" (<= 40 chars)
  viewCount?: number;
  likeCount?: number;
  published?: number; // Unix seconds
  authorVerified?: boolean;
  aiMade?: boolean;
}
```

### What stays inside `s:<id>` (read only on playback)

- `proxy` + diff-compressed `stub` (unchanged; optional future optimization: encode `common` / `d` as query strings).
- Optional heavy fields if needed later: capped `keywords` (top 8–10 tags) and `captions` (`language_code[]` only).

### One-time `streams-v2 → streams-v3` migration

In `loadStreamsOrMigrate()` ([netlify/edge-functions/community.ts](../netlify/edge-functions/community.ts)):

1. Read `streams-v3`. If non-null, return it.
2. Read `streams-v2`. If present:
   - Filter to active entries (`expiresAt > nowSec`) with valid 11-char IDs.
   - Copy as-is (all new metadata fields are optional, so v2 entries are immediately valid).
   - Write `streams-v3`, then delete `streams-v2`.
3. Optionally retain the `streams-v1` fallback only if `streams-v2` is also missing (can be removed once deployed and confirmed clean).

### Hardening bundled with `streams-v3`

- Strict 11-char YouTube ID validation on both `GET ?id=` and `POST`.
- Allowlist `proxy` against known Invidious instances and `stub.base` against `*.googlevideo.com`.
- Refuse to overwrite an already-active `s:<id>` entry on `POST`.
- Validate `X-Community-Token` matches `/^[0-9a-f]{48}$/` before recording/incrementing credits.
- Dynamic `Cache-Control` on `GET /api/community?id=<id>`:
  ```ts
  const remainingSec = Math.max(1, entry.expiresAt - nowSec);
  const sMaxAge = Math.min(remainingSec, 15 * 60);
  "Cache-Control": `public, max-age=${remainingSec}, s-maxage=${sMaxAge}`
  ```
  (Keep `404` as `no-store`.)

---

## 4. Virtual Playlists & Recommendations (All Opening in `List`)

From a single `GET /api/community` response, the **Discover** page derives playlists client-side and opens any of them in `List`:

- **Category (`isTopicAuthor` + `genre`):** Keep `isTopicAuthor()` to identify true **ATV songs** (`- Topic`), and pair it with `genre` to separate **Music Videos / Other Music** (`genre === "Music"` and `!isTopicAuthor`) from **non-music audio** (Podcasts / Education, Entertainment, Gaming, etc.).
- **Popularity:** Most Played (`viewCount`), Hidden Gems (high `likeCount / viewCount`).
- **Era:** New Releases vs Classics (`published`).
- **Trust / Filter:** Official & Verified (`authorVerified`), Non-AI (`!aiMade`).
- **Duration:** Quick listens, Long-form (20–60 min), Very long (60+ min).
- **Recommended for you (100% on-device, zero telemetry):**
  - `authorId` overlap with user's library/history.
  - 1-hop `related` ID overlap once the `relatedStreams` graph is enabled (below).
  - Weighted affinity on `genre`, `lengthSeconds`, and `published`.

---

## 5. Where to Store `relatedStreams` (Netlify vs Cloudflare vs Vercel)

| Platform                                                           | Fit in ytify today                                                     | Pros                                                                                                                                                                                                                         | Cons                                                                                                                        | Verdict                                                                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Netlify Blobs** _(existing `community-listening` store)_         | Already hosts `streams-v2`, `s:<id>`, `credits-v1`                     | Zero new infra, same origin (no CORS), trivial to add a `graph-v1` blob (`{ [id]: relatedIds[] }`)                                                                                                                           | Eventual consistency; full-blob rewrite on every `POST`; no query/index support; poor fit for a persistent multi-week graph | **Best for Phase 1** (small, 6-hour sliding window, top 6–8 IDs/track ≈ ~10–15 KB gzipped)     |
| **Cloudflare D1** _(new `DISCOVER_DB` binding in `wrangler.toml`)_ | Same `api` Worker (`src/backend/worker.ts`), isolated from `TRACKS_DB` | Proper SQLite indexes (`INSERT ... ON CONFLICT`, no full-blob rewrites); server-side reverse lookup (`WHERE dst IN (...)`) so clients never download the full graph; free tier is huge (5M reads/day, 100K writes/day, 5 GB) | Adds a D1 setup step + cross-origin CORS (already handled by `worker.ts`)                                                   | **Best for Phase 2** (persistent, cross-session recommendation graph fed by _all_ extractions) |
| **Cloudflare R2**                                                  | Same CF account                                                        | Zero egress, great for a single cacheable `graph-v1.json` snapshot                                                                                                                                                           | Not meant for per-`POST` read-modify-write; needs periodic aggregation                                                      | Good only if batch-built via cron/action                                                       |
| **Vercel**                                                         | Not used anywhere in ytify                                             | None over NF/CF for this workload                                                                                                                                                                                            | Third platform, extra CORS/latency, tighter hobby limits                                                                    | **Skip**                                                                                       |

### Recommended storage path

- **Phase 1 (ship fast, zero new infra):**
  - `streams-v3` + `s:<id>` in **Netlify Blobs**.
  - Optional `graph-v1` blob in the same `community-listening` store containing `{ [id]: string[] }` (top 6–8 11-char IDs only, cached `public, max-age=300`), fetched lazily only when opening **Discover**.
- **Phase 2 (when you want persistent, all-source discovery):**
  - Create a dedicated **Cloudflare D1** database (`ytify-discover`, bound as `DISCOVER_DB` in [wrangler.toml](../wrangler.toml) — separate from `TRACKS_DB`, which is reserved for shared CloudSync tracks) on `src/backend/worker.ts`:
    - `track_meta(id PRIMARY KEY, title, author, author_id, length_s, genre, views, likes, published, verified, ai_made, updated_at)`
    - `related_edges(src, dst, weight, last_seen, PRIMARY KEY (src, dst))` with an index on `dst`
  - Feed it from **any** extraction (proxied, direct, fallback) with **zero credits awarded** and **zero stream URLs stored**.
  - Client asks for matches/recommendations directly without downloading the whole graph.

---

## 6. Implementation Phases

1. **Backend & Client Schema (`streams-v3`):**
   - Update [netlify/edge-functions/community.ts](../netlify/edge-functions/community.ts) with `streams-v3`, `streams-v2 → streams-v3` migration, new optional metadata fields, dynamic `Cache-Control`, and hardening checks.
   - Update [src/modules/community.ts](../src/modules/community.ts) to send the extra metadata from the Invidious payload in `submitCommunityStream()`.
   - Update/expand unit tests in `scripts/community.test.ts`.
2. **New Lazy `Discover` Feature:**
   - Create `src/features/Discover/` (lazy-loaded via `solid-js/lazy`).
   - Move [Community.tsx](../src/features/Search/Community.tsx) and [Featured.tsx](../src/features/Library/Featured.tsx) into `src/features/Discover/`.
   - Add virtual community playlist cards opening into `List`, and keep every shelf's fallback/loading state wrapped in a `<div>` (`article > div` invariant).
3. **Navigation Cleanup & `discovery` Removal:**
   - Remove Community chip from Search and rename "Home" back to **Search**.
   - Remove Featured chip from Library.
   - Remove [setDiscoveries.ts](../src/modules/setDiscoveries.ts) and references to `drawer.discovery` (safely ignoring any legacy `discovery` key in persisted `localStorage`).
4. **Related-Streams Graph (Phase 1 `graph-v1` → Phase 2 D1):**
   - Add compact `related` ID ingestion (`graph-v1` in Netlify Blobs first, or straight to Cloudflare D1 if you want persistent cross-session edges immediately).
   - Wire "Recommended for you" in `Discover`.

---

## 7. Verification Checklist (Definition of Done)

- `bun fmt && bun lint`
- `bun test scripts/`
- `bun check`
- `bun run build` (confirm initial JS entry remains `<= 42 KB` gzipped and total `< 200 KB` gzipped)
- Manual check: Search / Discover / Library navigation on desktop & mobile (tooltips, bottom-nav spacing, `article > div` card containers, opening a Discover playlist in `List`).
