import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const distClient = path.resolve(import.meta.dirname, "../dist");

describe("custom PWA build output", () => {
  test("emits sw.js with content-hashed cache name and strict precache allowlist", () => {
    const swPath = path.join(distClient, "sw.js");
    expect(existsSync(swPath)).toBe(true);

    const sw = readFileSync(swPath, "utf-8");
    expect(sw).toMatch(/const CACHE_NAME = "ytify-[0-9a-f]{12}";/);
    expect(sw).toContain('"/index.html"');
    expect(sw).toContain('"/manifest.webmanifest"');
    expect(sw).toContain('"/remixicon.woff2"');
    expect(sw).toContain('"/logo/icon.svg"');
    expect(sw).toContain('"/logo/x192.png"');
    expect(sw).toContain('"/logo/x512.png"');
    expect(sw).toContain('"/shortcut-icons/memories-fill.png"');

    // Never precache SW itself, headers, Vite manifest, or large thumbnails
    expect(sw).not.toContain('"/sw.js"');
    expect(sw).not.toContain('"/_headers"');
    expect(sw).not.toContain('".vite/manifest.json"');
    expect(sw).not.toContain('"ytify_thumbnail_max.webp"');
    expect(sw).not.toContain('"ytify_thumbnail_min.webp"');

    // Never hijack API or static storage routes
    expect(sw).toContain('BASE + "api/"');
    expect(sw).toContain('BASE + "ss"');
  });

  test("emits valid manifest.webmanifest linked from index.html", () => {
    const manifestPath = path.join(distClient, "manifest.webmanifest");
    const indexPath = path.join(distClient, "index.html");
    expect(existsSync(manifestPath)).toBe(true);
    expect(existsSync(indexPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
    expect(manifest.short_name).toBe("Ytify");
    expect(manifest.display).toBe("standalone");
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

    const html = readFileSync(indexPath, "utf-8");
    expect(html).toMatch(
      /<link rel="manifest" href="\/manifest\.webmanifest"\s*\/?>/,
    );
  });
});
