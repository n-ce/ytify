import { createSignal, For, onCleanup, createEffect } from "solid-js";
import { store, setStore, t } from "@stores";
import { stripTopic } from "@utils";

interface LyricLine {
  time?: number;
  text: string;
}

interface LyricsResult {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  duration?: number;
}

interface CachedLyrics {
  synced: boolean;
  lines: LyricLine[];
}

const PROVIDERS = [
  { name: "lrclib", base: "https://lrclib.net/api" },
  { name: "karalyr", base: "https://karalyr.com/api" },
] as const;

const lyricsCache = new Map<string, CachedLyrics>();

function parseSyncedLrc(lrc: string, offset = 0): LyricLine[] {
  const parsed: LyricLine[] = [];
  for (const line of lrc.split("\n")) {
    const match = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
    if (!match) continue;
    // Strip inline enhanced LRC word timestamps like <00:12.34>
    const text = match[3].replace(/<\d+:\d+(?:\.\d+)?>/g, "").trim();
    if (!text) continue;
    const mm = parseFloat(match[1]);
    const ss = parseFloat(match[2]);
    parsed.push({ time: Math.max(0, mm * 60 + ss - offset), text });
  }
  return parsed;
}

function parsePlainLyrics(plain: string): LyricLine[] {
  return plain
    .split("\n")
    .map((line) => ({ text: line.trim() }))
    .filter((line) => line.text.length > 0);
}

function pickBestSearchMatch(
  items: LyricsResult[],
  localDuration: number,
): LyricsResult | null {
  if (!items.length) return null;
  const score = (item: LyricsResult) => {
    const hasSynced = Boolean(item.syncedLyrics?.trim());
    const diff =
      item.duration && localDuration
        ? Math.abs(item.duration - localDuration)
        : 30;
    return (hasSynced ? 0 : 1000) + diff;
  };
  return [...items].sort((a, b) => score(a) - score(b))[0] ?? null;
}

async function fetchLyricsJson<T>(
  url: string,
  signal: AbortSignal,
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal,
      headers: {
        "Lrclib-Client": `ytify ${Build} (https://github.com/n-ce/ytify)`,
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    return null;
  }
}

async function resolveLyrics(
  title: string,
  artist: string,
  duration: number,
  signal: AbortSignal,
): Promise<CachedLyrics | null> {
  const exactParams = new URLSearchParams({
    track_name: title,
    artist_name: artist,
    ...(duration > 0 ? { duration: duration.toString() } : {}),
  });
  const searchParams = new URLSearchParams({
    track_name: title,
    artist_name: artist,
  });

  let plainFallback: LyricsResult | null = null;

  for (const provider of PROVIDERS) {
    const candidates: (LyricsResult | null)[] = [
      await fetchLyricsJson<LyricsResult>(
        `${provider.base}/get?${exactParams.toString()}`,
        signal,
      ),
    ];

    // If exact /get didn't give synced lyrics, try fuzzy /search.
    if (!candidates[0]?.syncedLyrics?.trim()) {
      const searchRes = await fetchLyricsJson<LyricsResult[]>(
        `${provider.base}/search?${searchParams.toString()}`,
        signal,
      );
      if (Array.isArray(searchRes)) {
        candidates.push(pickBestSearchMatch(searchRes, duration));
      }
    }

    for (const candidate of candidates) {
      if (!candidate) continue;
      if (candidate.syncedLyrics?.trim()) {
        const offset =
          candidate.duration && duration
            ? (duration - candidate.duration) / 2
            : 0;
        const lines = parseSyncedLrc(candidate.syncedLyrics, offset);
        if (lines.length > 0) {
          return { synced: true, lines };
        }
      }
      if (!plainFallback && candidate.plainLyrics?.trim()) {
        plainFallback = candidate;
      }
    }
  }

  if (plainFallback?.plainLyrics) {
    const lines = parsePlainLyrics(plainFallback.plainLyrics);
    if (lines.length > 0) return { synced: false, lines };
  }

  return null;
}

export default function (props: { onClose: () => void }) {
  const [lrcMap, setLrcMap] = createSignal<LyricLine[]>([
    { text: t("loading") },
  ]);
  const [activeLine, setActiveLine] = createSignal(-1);
  let lyricsSection!: HTMLDivElement;

  function applyLyrics(result: CachedLyrics, isActive: () => boolean) {
    setLrcMap(result.lines);
    setActiveLine(-1);

    if (!result.synced) {
      setStore((s) => {
        s.player.lrcSync = undefined;
      });
      return;
    }

    const parsedLines = result.lines;
    let lastIndex = -1;
    setStore((s) => {
      s.player.lrcSync = (d: number) => {
        if (!isActive()) return;
        let currentIndex = -1;
        for (let i = 0; i < parsedLines.length; i++) {
          const time = parsedLines[i].time;
          if (typeof time === "number" && time <= d) {
            currentIndex = i;
          } else {
            break;
          }
        }

        if (currentIndex !== lastIndex) {
          lastIndex = currentIndex;
          setActiveLine(currentIndex);
          if (currentIndex < 0) return;
          lyricsSection?.children[currentIndex]?.scrollIntoView({
            block: "center",
            behavior: "smooth",
          });
        }
      };
    });
  }

  createEffect(
    () => ({
      title: store.player.stream.title,
      author: store.player.stream.author,
      id: store.player.stream.id,
    }),
    ({ title, author, id }) => {
      if (!id) return;
      if (!author) {
        setStore((s) => {
          s.snackbar = t("lyrics_artist_not_available");
        });
        props.onClose();
        return;
      }

      const controller = new AbortController();
      let active = true;

      const cached = lyricsCache.get(id);
      if (cached) {
        applyLyrics(cached, () => active);
        return () => {
          active = false;
          setStore((s) => {
            s.player.lrcSync = undefined;
          });
        };
      }

      setLrcMap([{ text: t("loading") }]);
      setActiveLine(-1);
      setStore((s) => {
        s.player.lrcSync = undefined;
      });

      const artist = stripTopic(author);
      const duration = Math.floor(store.player.fullDuration || 0);

      const loadLyrics = async () => {
        if (id.startsWith("nd:") && store.config.navidrome) {
          const { getNavidromeLyrics } =
            await import("@modules/navidrome/playback");
          const ndLyrics = await getNavidromeLyrics(id);
          if (ndLyrics) return ndLyrics;
        }
        return resolveLyrics(title, artist, duration, controller.signal);
      };

      void loadLyrics()
        .then((result) => {
          if (!active) return;
          if (!result) {
            setStore((s) => {
              s.snackbar = t("lyrics_no_found");
            });
            props.onClose();
            return;
          }
          lyricsCache.set(id, result);
          applyLyrics(result, () => active);
        })
        .catch((err) => {
          if (!active || (err as Error)?.name === "AbortError") return;
          setStore((s) => {
            s.snackbar = t("lyrics_failed");
          });
          props.onClose();
        });

      return () => {
        active = false;
        controller.abort();
        setStore((s) => {
          s.player.lrcSync = undefined;
        });
      };
    },
  );

  onCleanup(() => {
    setStore((s) => {
      s.player.lrcSync = undefined;
    });
  });

  return (
    <div ref={lyricsSection} class="lyrics">
      <For each={lrcMap()}>
        {(item, i) => (
          <p
            class={{
              active: activeLine() === i(),
              seekable: typeof item.time === "number",
            }}
            onClick={() => {
              if (typeof item.time !== "number") return;
              store.player.audio.currentTime = item.time;
            }}
          >
            {item.text}
          </p>
        )}
      </For>
    </div>
  );
}
