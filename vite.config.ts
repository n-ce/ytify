import { defineConfig, PluginOption } from "vite";
import solid from "@solidjs/vite-plugin";
import autoprefixer from "autoprefixer";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path, { resolve } from "node:path";

const pkg = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "./package.json"), "utf-8"),
);

const localesDir = resolve(import.meta.dirname, "./src/locales");

export default defineConfig(({ command }) => ({
  base: process.env.VITE_BASE_PATH || "/",
  define: {
    Locales: existsSync(localesDir)
      ? readdirSync(localesDir).map((file) => file.slice(0, 2))
      : [],
    Build: JSON.stringify("v" + pkg.version),
  },
  server: {
    port: 3000,
  },
  build: {
    target: "esnext",
    assetsInlineLimit: 0,
  },
  resolve: {
    alias: {
      "@stores": path.resolve(import.meta.dirname, "./src/store.ts"),
      "@config": path.resolve(import.meta.dirname, "./src/config.ts"),
      "@utils": path.resolve(import.meta.dirname, "./src/utils.ts"),
      "@modules": path.resolve(import.meta.dirname, "./src/modules"),
      "@components": path.resolve(import.meta.dirname, "./src/components"),
      "@features": path.resolve(import.meta.dirname, "./src/features"),
    },
  },
  plugins: [
    solid({ start: false, diagnostics: true }),
    apiMiddleware(command === "serve"),
    pwaPlugin(command === "build"),
  ],
  css: {
    postcss: {
      plugins: [autoprefixer()],
    },
  },
}));

const STATIC_PRECACHE_ALLOWLIST = new Set([
  "index.html",
  "404.html",
  "manifest.webmanifest",
  "remixicon.woff2",
  "logo/icon.svg",
  "logo/x192.png",
  "logo/x512.png",
  "shortcut-icons/memories-fill.png",
  "shortcut-icons/heart-fill.png",
  "shortcut-icons/calendar-schedule-fill.png",
]);

function collectFiles(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry);
    const rel = prefix ? `${prefix}/${entry}` : entry;
    if (statSync(full).isDirectory()) {
      files.push(...collectFiles(full, rel));
    } else {
      files.push(rel);
    }
  }
  return files;
}

function shouldPrecache(relPath: string): boolean {
  if (STATIC_PRECACHE_ALLOWLIST.has(relPath)) return true;
  if (/^assets\/.*\.(js|css|svg|woff2|webp|png)$/.test(relPath)) return true;
  return false;
}

function buildServiceWorker(outDir: string, base: string): void {
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  const relFiles = collectFiles(outDir).filter(shouldPrecache).sort();

  const hash = createHash("sha256");
  for (const rel of relFiles) {
    hash.update(rel);
    hash.update(readFileSync(path.join(outDir, rel)));
  }
  const cacheName = `ytify-${hash.digest("hex").slice(0, 12)}`;
  const precacheUrls = relFiles.map((rel) => `${normalizedBase}${rel}`);

  const swCode = `const CACHE_NAME = ${JSON.stringify(cacheName)};
const BASE = ${JSON.stringify(normalizedBase)};
const PRECACHE_URLS = ${JSON.stringify(precacheUrls)};
const PRECACHE_SET = new Set(PRECACHE_URLS);
const INDEX_URL = BASE + "index.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(PRECACHE_URLS.map((url) => new Request(url, { cache: "reload" })))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.headers.has("range")) return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (
    url.pathname.startsWith(BASE + "api/") ||
    url.pathname === BASE + "ss" ||
    url.pathname.startsWith(BASE + "ss/")
  ) {
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      caches.match(INDEX_URL).then((cached) => cached || fetch(req))
    );
    return;
  }

  if (!PRECACHE_SET.has(url.pathname)) return;

  event.respondWith(
    caches.match(url.pathname).then((cached) => cached || fetch(req))
  );
});
`;

  writeFileSync(path.join(outDir, "sw.js"), swCode, "utf-8");
  const totalBytes = relFiles.reduce(
    (sum, rel) => sum + statSync(path.join(outDir, rel)).size,
    0,
  );
  console.log(
    `[pwa] emitted sw.js (${cacheName}): ${relFiles.length} precached files (${(totalBytes / 1024).toFixed(1)} KB)`,
  );
}

const pwaPlugin = (enabled: boolean): PluginOption => {
  if (!enabled) return [];
  let root = process.cwd();
  let base = "/";
  let outDir = "";

  return {
    name: "ytify-pwa",
    apply: "build",
    configResolved(config) {
      root = config.root;
      base = config.base;
      outDir = path.resolve(root, config.build.outDir || "dist");
    },
    closeBundle() {
      if (this.environment?.name === "ssr") return;
      const resolvedOutDir = path.resolve(
        root,
        this.environment?.config.build.outDir || outDir,
      );
      if (existsSync(path.join(resolvedOutDir, "index.html"))) {
        buildServiceWorker(resolvedOutDir, base);
      }
    },
  };
};

const apiMiddleware = (serve: boolean): PluginOption =>
  serve
    ? {
        name: "api-middleware",
        configureServer(server) {
          const endpoints = [
            "album",
            "artist",
            "catalog",
            "channel",
            "cron",
            "featured",
            "gallery",
            "playlist",
            "recommend",
            "search",
            "search-albums",
            "music-search-suggestions",
            "search-suggestions",
            "similar",
            "songdata",
            "stream-gate",
            "subfeed",
            "sync",
            "syncHash",
            "hash",
            "library",
          ];
          server.middlewares.use(async (req, res, next) => {
            const url = new URL(req.url || "", "http://localhost");
            const reqPath = url.pathname
              .replace(/^\/api\//, "")
              .replace(/^\//, "");

            const isKnownEndpoint =
              endpoints.some(
                (ep) => reqPath === ep || reqPath.startsWith(`${ep}/`),
              ) || req.url?.startsWith("/api/");

            if (isKnownEndpoint) {
              const { createLocalAdapter } = await server.ssrLoadModule(
                "./src/backend/localAdapter.ts",
              );
              const adapter = createLocalAdapter();
              return adapter(req, res);
            } else {
              next();
            }
          });
        },
      }
    : [];
