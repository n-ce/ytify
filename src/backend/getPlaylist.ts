import { YTNodes } from "youtubei.js";
import {
  getClient,
  getThumbnail,
  formatDuration,
  formatThumbnailId,
  getVideoId,
  getLockupMeta,
  extractMusicArtists,
} from "./utils.js";

export default async function (
  id: string,
  all?: boolean,
): Promise<YTPlaylistItem> {
  const yt = await getClient();
  let playlist: any = null;
  let items: any[] = [];
  let name = "Unknown Playlist";
  let author = "";
  let img = "";

  // 1. Attempt YouTube Music playlist fetch first (natively returns ATVs/songs for music content)
  try {
    const musicPlaylist = await yt.music.getPlaylist(id);
    if (musicPlaylist) {
      playlist = musicPlaylist;
      items = musicPlaylist.items || [];
      const header = musicPlaylist.header;
      if (header?.is(YTNodes.MusicDetailHeader)) {
        const detail = header.as(YTNodes.MusicDetailHeader);
        name = detail.title?.toString() || name;
        author = detail.author?.name || author;
        img = formatThumbnailId(detail.thumbnails?.[0]?.url);
      } else if (header?.is(YTNodes.MusicEditablePlaylistDetailHeader)) {
        const editable = header.as(YTNodes.MusicEditablePlaylistDetailHeader);
        const detail = editable.header?.as(YTNodes.MusicDetailHeader);
        if (detail) {
          name = detail.title?.toString() || name;
          author = detail.author?.name || author;
          img = formatThumbnailId(detail.thumbnails?.[0]?.url);
        }
      }
    }
  } catch {
    // Non-music playlist or fetch failure: fallback to standard YouTube
  }

  // 2. Fallback to standard YouTube playlist if music fetch returned nothing
  if (!playlist) {
    try {
      const ytPlaylist = await yt.getPlaylist(id);
      playlist = ytPlaylist;
      items = ytPlaylist.videos || [];
      name = ytPlaylist.info?.title || name;
      author = ytPlaylist.info?.author?.name || author;
      img = formatThumbnailId(
        ytPlaylist.info?.thumbnails?.[0]?.url ||
          getThumbnail((ytPlaylist.videos?.[0] as any)?.id),
      );
    } catch {
      // Return empty if neither succeeded
      return {
        id,
        name: "Unknown Playlist",
        author: "",
        img: "",
        type: "playlist",
        items: [],
      };
    }
  }

  const allItems: YTItem[] = [];

  const mapItems = (nodes: any[]) => {
    nodes.forEach((item: any) => {
      if (item.is(YTNodes.PlaylistVideo)) {
        const video = item.as(YTNodes.PlaylistVideo);
        const videoId = video.id;
        if (videoId) {
          allItems.push({
            id: videoId,
            title: video.title?.toString() || "Unknown",
            author: video.author?.name || author || "Unknown",
            authorId: video.author?.id || "",
            duration: formatDuration(video.duration?.text),
            subtext: video.author?.name || author || "",
            type: "video" as const,
          });
        }
      } else if (item.is(YTNodes.LockupView)) {
        const lockup = item.as(YTNodes.LockupView);
        if (lockup.content_id) {
          const {
            views,
            published,
            duration,
            author: lockupAuthor,
            authorId: lockupAuthorId,
          } = getLockupMeta(lockup);
          const itemAuthor = lockupAuthor || author || "Unknown";
          const subtext = (views || "") + (published ? " • " + published : "");

          allItems.push({
            id: lockup.content_id,
            title: lockup.metadata?.title?.toString() || "Unknown",
            author: itemAuthor,
            authorId: lockupAuthorId || "",
            duration: formatDuration(duration),
            subtext,
            type: "video" as const,
          });
        }
      } else if (item.is(YTNodes.MusicResponsiveListItem)) {
        const song = item.as(YTNodes.MusicResponsiveListItem);
        const videoId = getVideoId(song);
        if (videoId) {
          const itemType = (
            (song as any).item_type === "video" ? "video" : "song"
          ) as "video" | "song";

          const fallbackAuthor =
            author && author !== "Unknown" ? author : "YouTube Music";
          const artists =
            itemType === "song"
              ? extractMusicArtists(song, fallbackAuthor)
              : undefined;
          const rawAuthor =
            (artists?.map((a) => a.name).join(", ") ||
              (song as any).author?.name ||
              fallbackAuthor) ??
            "YouTube Music";

          const rawThumbs = Array.isArray((song as any).thumbnail)
            ? (song as any).thumbnail
            : song.thumbnail?.contents || [];
          const songImg = formatThumbnailId(getThumbnail([...rawThumbs]));

          allItems.push({
            id: videoId,
            title: song.title?.toString() || "Unknown",
            duration: formatDuration(song.duration?.text),
            subtext: song.album?.name || name || "",
            type: itemType,
            ...(song.album?.id ? { albumId: song.album.id } : {}),
            ...(song.album?.name ? { albumTitle: song.album.name } : {}),
            ...(songImg.startsWith("/") ? { img: songImg } : {}),
            ...(artists?.length
              ? { artists }
              : {
                  author: rawAuthor,
                  authorId: (song as any).author?.channel_id || "",
                }),
          });
        }
      }
    });
  };

  mapItems(items || []);

  if (all && playlist?.has_continuation) {
    while (playlist.has_continuation) {
      playlist = await playlist.getContinuation();
      mapItems(playlist.items || playlist.contents || []);
    }
  }

  return {
    id: playlist?.id || id,
    name,
    author,
    img,
    type: "playlist",
    items: allItems,
  };
}
