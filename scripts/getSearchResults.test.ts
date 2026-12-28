import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  fetchInvidiousSearch,
  isInvidiousFilter,
  mapInvidiousSearchItem,
  resetSearchInstanceForTests,
} from "../src/modules/getSearchResults";

const originalFetch = globalThis.fetch;

describe("getSearchResults (Invidious)", () => {
  beforeEach(() => {
    resetSearchInstanceForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("isInvidiousFilter matches YouTube filters plus Topic song/artist search", () => {
    for (const f of [
      "all",
      "song",
      "artist",
      "relevance",
      "upload_date",
      "view_count",
      "playlist",
      "channel",
    ]) {
      expect(isInvidiousFilter(f)).toBe(true);
    }
    expect(isInvidiousFilter("album")).toBe(false);
  });

  test("mapInvidiousSearchItem maps video and filters Shorts (< 90s)", () => {
    const short = mapInvidiousSearchItem({
      type: "video",
      videoId: "short123456",
      title: "Short clip",
      lengthSeconds: 45,
    });
    expect(short).toBeNull();

    const video = mapInvidiousSearchItem({
      type: "video",
      videoId: "vid12345678",
      title: "Long Mix",
      author: "Lofi Channel",
      authorId: "UCabc123",
      lengthSeconds: 3665,
      viewCountText: "1.2M views",
      publishedText: "2 years ago",
    }) as YTItem;

    expect(video).toEqual({
      id: "vid12345678",
      title: "Long Mix",
      duration: "1:01:05",
      author: "Lofi Channel",
      authorId: "UCabc123",
      subtext: "1.2M views • 2 years ago",
      type: "video",
    });
  });

  test("mapInvidiousSearchItem maps playlist and channel to YTListItem shape", () => {
    const mix = mapInvidiousSearchItem({
      type: "playlist",
      playlistId: "RDabc12345678",
      title: "Mix - Chill Beats",
      author: "YouTube",
    });
    expect(mix).toBeNull();

    const playlist = mapInvidiousSearchItem({
      type: "playlist",
      playlistId: "PL12345",
      title: "Chill Beats",
      author: "Curator",
      videoCount: 42,
      playlistThumbnail: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
    }) as YTPlaylistItem;

    expect(playlist).toEqual({
      id: "PL12345",
      name: "Chill Beats",
      author: "Curator",
      videoCount: "42 videos",
      img: "abc12345678",
      type: "playlist",
    });

    const channel = mapInvidiousSearchItem({
      type: "channel",
      authorId: "UC999",
      author: "Music Lab",
      subCount: 1500,
      videoCount: 12,
      description: "Daily beats",
      authorThumbnails: [
        {
          url: "https://yt3.googleusercontent.com/ytc/avatarId123=s176-c-k-c0x00ffffff-no-rj",
          width: 176,
        },
        {
          url: "https://yt3.googleusercontent.com/ytc/avatarId123=s88-c-k-c0x00ffffff-no-rj",
          width: 88,
        },
      ],
    }) as YTChannelItem;

    expect(channel).toEqual({
      id: "UC999",
      name: "Music Lab",
      subscribers: "1,500 subscribers",
      videoCount: "12 videos",
      description: "Daily beats",
      img: "/ytc/avatarId123",
      type: "channel",
    });
  });

  test("fetchInvidiousSearch fails over and remembers working instance", async () => {
    const calls: string[] = [];
    let failedOrigin: string | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const origin = new URL(String(input)).origin;
      calls.push(origin);
      if (!failedOrigin) {
        failedOrigin = origin;
        return new Response("error", { status: 503 });
      }
      if (origin === failedOrigin) {
        return new Response("error", { status: 503 });
      }
      return new Response(
        JSON.stringify([
          {
            type: "video",
            videoId: "ok123456789",
            title: "Working Result",
            author: "Tester",
            authorId: "UC1",
            lengthSeconds: 180,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const first = await fetchInvidiousSearch("lofi", "relevance");
    expect(first).toHaveLength(1);
    expect(calls).toHaveLength(2);
    const winningOrigin = calls[1];

    calls.length = 0;
    const second = await fetchInvidiousSearch("jazz", "playlist");
    expect(second).toHaveLength(1);
    expect(calls).toEqual([winningOrigin]);
  });

  test("fetchInvidiousSearch sorts upload_date and view_count accurately", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          {
            type: "video",
            videoId: "oldHighView",
            title: "Old Viral",
            lengthSeconds: 200,
            published: 1600000000,
            viewCount: 5_000_000,
          },
          {
            type: "video",
            videoId: "newLowView1",
            title: "Brand New",
            lengthSeconds: 200,
            published: 1750000000,
            viewCount: 1200,
          },
          {
            type: "video",
            videoId: "midMidView1",
            title: "Mid Video",
            lengthSeconds: 200,
            publishedText: "2 days ago",
            viewCountText: "45K views",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const byDate = await fetchInvidiousSearch("lofi", "upload_date");
    expect(byDate.map((i) => i.id)).toEqual([
      "midMidView1",
      "newLowView1",
      "oldHighView",
    ]);

    const byViews = await fetchInvidiousSearch("lofi", "view_count");
    expect(byViews.map((i) => i.id)).toEqual([
      "oldHighView",
      "midMidView1",
      "newLowView1",
    ]);
  });

  test("fetchInvidiousSearch queries with and without '- Topic', excludes live, dedupes by priority", async () => {
    const requestedQueries: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const q = new URL(String(input)).searchParams.get("q") || "";
      requestedQueries.push(q);
      if (q.endsWith(" - Topic")) {
        return new Response(
          JSON.stringify([
            {
              type: "video",
              videoId: "topicSong01",
              title: "Quiet",
              author: "This Will Destroy You - Topic",
              authorId: "UCtopic1",
              lengthSeconds: 300,
            },
            {
              type: "video",
              videoId: "liveItem001",
              title: "Live Radio",
              author: "Someone - Topic",
              authorId: "UClive1",
              lengthSeconds: 0,
              liveNow: true,
            },
            {
              type: "video",
              videoId: "normalVid01",
              title: "Quiet (Live)",
              author: "Some Fan Channel",
              authorId: "UCfan1",
              lengthSeconds: 300,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify([
          {
            type: "video",
            videoId: "oacTrack001",
            title: "Threads",
            author: "twdy",
            authorId: "UCoac1",
            authorVerified: true,
            description: "",
            publishedText: "2 years ago",
            lengthSeconds: 320,
          },
          {
            type: "video",
            videoId: "zeroAge0001",
            title: "The Mighty Rio Grande",
            author: "Artist",
            authorId: "UCzero1",
            publishedText: "0 seconds ago",
            lengthSeconds: 300,
          },
          {
            type: "video",
            videoId: "topicSong01",
            title: "Quiet (dup)",
            author: "Some Uploader",
            authorId: "UCdup1",
            publishedText: "0 seconds ago",
            lengthSeconds: 300,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const songs = await fetchInvidiousSearch("this will destroy you", "song");
    expect(requestedQueries).toContain("this will destroy you - Topic");
    expect(requestedQueries).toContain("this will destroy you");
    // Priority: Topic > "0 seconds ago" > OAC; duplicate topicSong01 kept as Topic; live excluded
    expect(songs.map((s) => s.id)).toEqual([
      "topicSong01",
      "zeroAge0001",
      "oacTrack001",
    ]);
    expect(songs.every((s) => s.type === "song")).toBe(true);
    expect((songs[0] as YTItem).author).toBe("This Will Destroy You - Topic");
    expect((songs[0] as YTItem).subtext).toBeUndefined();
    expect((songs[1] as YTItem).author).toBe("Artist - Topic");
    expect((songs[2] as YTItem).author).toBe("twdy - Topic");
  });

  test("fetchInvidiousSearch groups song results by most frequent authorId", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          {
            type: "video",
            videoId: "singleTopic",
            title: "Solo Track",
            author: "Other Artist - Topic",
            authorId: "UCsSolo",
            lengthSeconds: 200,
          },
          {
            type: "video",
            videoId: "mainSong001",
            title: "Song 1",
            author: "Main Artist",
            authorId: "UCmain",
            publishedText: "0 seconds ago",
            lengthSeconds: 210,
          },
          {
            type: "video",
            videoId: "mainSong002",
            title: "Song 2",
            author: "Main Artist",
            authorId: "UCmain",
            publishedText: "0 seconds ago",
            lengthSeconds: 220,
          },
          {
            type: "video",
            videoId: "mainSong003",
            title: "Song 3",
            author: "Main Artist",
            authorId: "UCmain",
            authorVerified: true,
            description: "",
            publishedText: "1 year ago",
            lengthSeconds: 230,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const songs = await fetchInvidiousSearch("main artist", "song");
    expect(songs.map((s) => s.id)).toEqual([
      "mainSong001",
      "mainSong002",
      "mainSong003",
      "singleTopic",
    ]);
  });

  test("fetchInvidiousSearch falls back to verified OAC Art Tracks when no '- Topic' suffix exists", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          {
            type: "video",
            videoId: "oacTrack001",
            title: "Take Me Somewhere Nice",
            author: "mogwaiTV",
            authorId: "UCqEG1Kwq26Zv2JfqdAwj9kg",
            authorVerified: true,
            description: "",
            lengthSeconds: 418,
          },
          {
            type: "video",
            videoId: "regularVid1",
            title: "Mogwai Live Review",
            author: "Music Critic",
            authorId: "UCcritic",
            authorVerified: true,
            description: "My thoughts on the new album...",
            lengthSeconds: 600,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const songs = await fetchInvidiousSearch("mogwai", "song");
    expect(songs).toHaveLength(1);
    expect(songs[0].id).toBe("oacTrack001");
    expect(songs[0].type).toBe("song");
    expect((songs[0] as YTItem).subtext).toBeUndefined();
  });

  test("fetchInvidiousSearch queries '- Topic' and filters to Topic artists", async () => {
    let requestedUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify([
          {
            type: "channel",
            authorId: "UCartistTopic",
            author: "This Will Destroy You - Topic",
            subCount: 12000,
          },
          {
            type: "channel",
            authorId: "UCtinyTopic",
            author: "Tiny Artist - Topic",
            subCount: 5,
          },
          {
            type: "channel",
            authorId: "UCfanChannel",
            author: "Fan Archive",
            subCount: 500,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const artists = await fetchInvidiousSearch(
      "this will destroy you",
      "artist",
    );
    expect(new URL(requestedUrl).searchParams.get("q")).toBe(
      "this will destroy you - Topic",
    );
    expect(new URL(requestedUrl).searchParams.get("type")).toBe("channel");
    expect(artists).toHaveLength(1);
    expect(artists[0]).toEqual({
      id: "UCartistTopic",
      name: "This Will Destroy You",
      img: "",
      type: "artist",
    });
  });
});
