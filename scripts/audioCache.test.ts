import { describe, expect, test } from "bun:test";
import {
  CACHE_BUDGET_BYTES,
  MAX_CACHE_ITEM_BYTES,
  computeRetentionScore,
  type RetentionInput,
} from "../src/modules/audioCache";

const NOW = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

const base = (overrides: Partial<RetentionInput> = {}): RetentionInput => ({
  id: "trk00000001",
  sizeBytes: 4 * MB,
  playCount: 1,
  lastPlayedMs: NOW,
  nowMs: NOW,
  inFavorites: false,
  inLiked: false,
  inListenLater: false,
  customCollectionCount: 0,
  ...overrides,
});

describe("smart OPFS cache retention scoring", () => {
  test("exports sane byte caps", () => {
    expect(MAX_CACHE_ITEM_BYTES).toBe(15 * MB);
    expect(CACHE_BUDGET_BYTES).toBe(500 * MB);
  });

  test("favorites and curated collection items outrank history-only plays", () => {
    const historyOnly = computeRetentionScore(base({ playCount: 1 }));
    const fav = computeRetentionScore(
      base({ inFavorites: true, playCount: 1 }),
    );
    const liked = computeRetentionScore(base({ inLiked: true, playCount: 1 }));
    const custom = computeRetentionScore(
      base({ customCollectionCount: 2, playCount: 1 }),
    );

    expect(fav).toBeGreaterThan(liked);
    expect(liked).toBeGreaterThan(historyOnly);
    expect(custom).toBeGreaterThan(historyOnly);
  });

  test("higher playCount keeps frequently played tracks over one-off listens", () => {
    const once = computeRetentionScore(base({ playCount: 1 }));
    const frequent = computeRetentionScore(base({ playCount: 15 }));
    const obsessive = computeRetentionScore(base({ playCount: 100 }));

    expect(frequent).toBeGreaterThan(once);
    expect(obsessive).toBeGreaterThan(frequent);
    // Logarithmic curve prevents runaway linear domination
    expect(obsessive - frequent).toBeLessThan(frequent - once);
  });

  test("recency decay lowers score of stale tracks and size penalizes bloated files", () => {
    const recent = computeRetentionScore(base({ lastPlayedMs: NOW }));
    const stale = computeRetentionScore(
      base({ lastPlayedMs: NOW - 45 * DAY_MS }),
    );
    const small = computeRetentionScore(base({ sizeBytes: 3 * MB }));
    const huge = computeRetentionScore(base({ sizeBytes: 14 * MB }));

    expect(recent).toBeGreaterThan(stale);
    expect(small).toBeGreaterThan(huge);
  });
});
