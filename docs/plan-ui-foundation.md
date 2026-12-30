# Plan: ytify UI, Responsive UX, Theming & Accessibility Foundation

> **Status:** Draft (not locked — open questions below still need validation against real screenshots & usage)
> **Scope:** Zero new dependencies, solid blur-free surfaces (#413), persistent idle miniplayer (#417), dual-source audio (YouTube & YouTube Music).
> **Aesthetic Direction:** Metro (Zune / Track8), MeeGo, Rdio — typography-first, sharp `0–2px` geometry, quiet canvas, one purposeful accent, no Spotify/Apple Music clone chrome.

---

## 1. Problems Diagnosed

1. **Information Architecture (`Queue`):** Treating `Queue` as a permanent top-level nav tab creates a dead/empty screen half the time; cramming it into a narrow player rail makes reordering/removing cramped.
2. **Fragile Responsiveness (`orientation:`):** `@media (orientation: landscape | portrait)` breaks on narrow split-screen windows (crushed 2-column desktop grid) and vertical monitors (mobile layout).
3. **Broken Surface Theming (`src/modules/theme.ts` & `src/styles/tokens.css`):**
   - `--onBg` mixes `oklch(from var(--source) 85% ...)` even in dark mode, washing out panels.
   - Pure `#000` / `#fff` extremes + `accentDarkener` dividing RGB by 3 produces harsh/muddy colors.
   - Missing `color-scheme: light | dark` on `:root` causes mismatched native `<select>`, scrollbars, and form controls.
4. **Accessibility Gaps:**
   - Clickable `<i>` / `<span>` used instead of semantic `<button>` (missing keyboard activation & button roles).
   - Missing `:focus-visible` rings where `outline: none` is applied.
   - Low-contrast `opacity: 0.55–0.65` secondary text frequently falling below WCAG AA `4.5:1`.
   - Missing ARIA states (`aria-current="page"`, `aria-pressed`, `aria-expanded`, `aria-live="polite"` on `SnackBar`).
   - No `@media (prefers-reduced-motion: reduce)` handling.
5. **Mixed Visual Grammar:** Leftover pills, rounded card boxes, and inconsistent shadows clash with the Metro/Rdio text-header aesthetic.

---

## 2. Proposed Architecture

### 2.1 Information Architecture

- **Primary Nav (3 distinct tabs):**
  1. `Feed` — What's new & ready to play (`SubFeed`, `Featured`, `Discovery`).
  2. `Library` — What you saved & organized (`Collections`, `Playlists`, `Albums`, `History`, `Listen Later`, `Cached`, `Search Local`).
  3. `Search` — Find any audio stream across YouTube & YouTube Music.
  - Dynamic `{ListName}` appears only when a playlist, album, artist, or channel is open.
- **`Queue`:** Moved out of primary nav into the **Player** (1-tap "Up Next" button opening a full-size Queue view when needed, with useful empty-state launchers: _Start Radio_, _Shuffle Favorites_, _Resume History_).

### 2.2 Width-Based Responsive Breakpoints

Replace `orientation:` queries with 3 explicit width tiers:

- **Narrow (`< 768px`):** Single column — view header → scrollable content → persistent `MiniPlayer` (underlying `<progress>`) → bottom icon `NavBar`.
- **Medium (`768px–1100px`):** Left player rail (`~260–280px`) + **single-column** right list (no cramped 2-column grid).
- **Wide (`> 1100px`):** Left player rail (`~320px`) + 2-column `StreamItem` / 4-column `ListItem` grid.
- **Short viewport guard:** Cap Player artwork height (`max-height: 44dvh; object-fit: cover;`) so title, scrubber, and transport controls stay above the fold on `720p` laptops.

### 2.3 Surface Theming & Metro/Rdio Grammar

- **Dark theme:** `--bg: #0f0f11`, `--onBg: #17171a`, `--onBg2: #222226` (subtle `4–8%` album-hue tint only).
- **Light theme:** `--bg: #f6f6f7`, `--onBg: #ededf0`, `--onBg2: #e2e2e7`.
- **Text contrast:** Primary `--text` (`> 12:1`) and dedicated `--text-muted` (`>= 5.5:1`) instead of random `opacity: 0.55–0.65`.
- **Single accent:** Clamped `--accent` (`L ~72%` dark, `L ~42%` light) reserved for active playback progress, scrubber, focus rings, and active toggles.
- **Native integration:** Set `color-scheme: light` / `dark` on `:root`.
- **Geometry:** Sharp `0–2px` unframed thumbnails (`1:1` songs, `16:9` videos side-by-side naturally without forced boxes), zero blur, zero shadows.

### 2.4 Accessibility Baseline

- Convert clickable `<i>` / `<span>` controls to semantic `<button type="button">` with `aria-label`.
- Add consistent `:focus-visible` outlines using `--accent`.
- Wire `aria-current="page"` (active nav), `aria-pressed` (loop/lyrics/like/save progress), `aria-expanded` (`⋮` menus), and `aria-live="polite"` (`SnackBar`).
- Add `@media (prefers-reduced-motion: reduce)` disabling non-essential transitions.

---

## 3. Component Notes

- **`HeaderNav` / `HeaderActions`:** Cap `.header-nav-list` width (`flex: 0 1 12rem`) and keep exact shared `--header-h`.
- **`ActionsMenu`:** Inline under `StreamItem` (with slide-left collections pane) or under Player topbar; in 2-column wide grid, consider `grid-column: 1 / -1` when expanded to avoid uneven column gaps.
- **`Library`:** Separate transient `Search Local` toggle from persistent shelf tabs so switching tabs preserves state clarity.
- **`Queue`:** Keep `touch-action: none` strictly on `ri-draggable` handle; slim horizontal `queuetools`.
- **`StreamItem` / `ListItem`:** Clean flat rows directly on canvas; no boxes/shadows around rows.

---

## 4. Suggested Execution Slices

1. **Slice 1 — Theming & A11y Tokens:** Fix dark/light surface lightnesses in `theme.ts` & `tokens.css`, add `--text-muted`, `--accent`, `color-scheme`, `:focus-visible`, and `prefers-reduced-motion`.
2. **Slice 2 — Responsive Breakpoints:** Switch `layout.css` from `orientation:` to `<768 / 768–1100 / >1100` + `max-height: 44dvh` Player artwork cap.
3. **Slice 3 — Semantic Controls & ARIA:** Convert clickable `<i>` / `<span>` in `HeaderNav`, `Player`, `Controls`, `ActionsMenu` to `<button>` with proper ARIA attributes.
4. **Slice 4 — IA Polish (once confirmed):** Evaluate promoting `Feed` to top-level nav and moving `Queue` behind the Player's "Up Next" trigger.

---

## 5. Open Questions (Not Yet Convinced / To Validate)

- Does **`Feed · Library · Search`** feel genuinely better in practice, or do users expect `Queue` in the primary nav when managing long queues?
- **Sharp `0px` vs. subtle `2px`** corners for thumbnails, inputs, and menus.
- Whether **Search** on desktop should stay a persistent pill in the header, become a flat hairline input matching Metro, or stay a separate pivot tab.
- Whether **inline `ActionsMenu`** in a 2-column grid should span full width (`grid-column: 1 / -1`) or keep matching the `StreamItem` width (accepting the uneven gap).
- Whether **albums** should continue hiding the Player panel (full-width jump) or keep the Player rail consistent across every view.
- Validate contrast & density visually on real **desktop (`1280×720`)** and **mobile (`390×844`)** screenshots before committing.
