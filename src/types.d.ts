import type { JSXElement } from "solid-js";
import type en from "./locales/en.json";

declare global {
  type TranslationKeys = keyof typeof en;
  type SyncState = "synced" | "syncing" | "dirty" | "error";
  type Features =
    | "search"
    | "discover"
    | "library"
    | "navidrome"
    | "player"
    | "list"
    | "settings"
    | "queue";
  type Context =
    | ""
    | "search"
    | "playlists"
    | "collection"
    | "channels"
    | "queue"
    | "album"
    | "navidrome";

  interface TrackAudioMeta {
    suffix?: string;
    bitRate?: number;
    bitDepth?: number;
    samplingRate?: number;
    size?: number;
    contentType?: string;
    year?: number;
    genre?: string;
    playCount?: number;
    starred?: boolean;
    track?: number;
    discNumber?: number;
  }

  interface YTImage {
    url: string;
    width: number;
    height: number;
  }
  // For Library Usage
  interface TrackItem {
    id: string;
    title: string;
    duration: string;
    author: string;
    authorId: string;
    img?: string;
    modified?: number;
    playCount?: number; // Device-local play count for smart OPFS cache eviction
    lastPlayed?: number; // Device-local last-played timestamp (ms)
    albumId?: string;
    albumTitle?: string;
    audioMeta?: TrackAudioMeta;
    context?: {
      src: Context;
      id: string;
    };
  }
  // For Network Usage
  interface YTItem extends TrackItem {
    img?: string;
    albumId?: string;
    albumTitle?: string;
    subtext?: string;
    type: "video" | "song";
  }

  interface ListItem {
    id: string;
    name: string;
    img: string;
    class?: string;
  }

  interface YTChannelItem extends ListItem {
    type: "channel";
    subscribers?: string;
    videoCount?: string;
    description?: string;
    items?: YTItem[];
  }

  interface YTPlaylistItem extends ListItem {
    type: "playlist";
    author?: string;
    videoCount?: string;
    items?: YTItem[];
    hasContinuation?: boolean;
  }

  interface YTArtistItem extends ListItem {
    type: "artist";
    subscribers?: string;
    items?: YTItem[];
    albums?: YTAlbumItem[];
    eps?: YTAlbumItem[];
    featuredOn?: YTPlaylistItem[];
    relatedArtists?: YTArtistItem[];
  }

  interface YTAlbumItem extends ListItem {
    type: "album";
    author: string;
    year?: string;
    playlistId?: string;
    items?: YTItem[];
  }

  type YTListItem = YTChannelItem | YTPlaylistItem | YTArtistItem | YTAlbumItem;

  type Collection = { [index: string]: TrackItem };

  type Channel = ListItem;
  type Playlist = ListItem & {
    author: string;
  };
  type Album = Playlist;

  type LibraryAlbums = Album[];

  interface Meta {
    version: number;
    tracks: number;
    [index: string]: number;
  }

  type AudioStream = {
    type: string;
    bitrate: string;
    encoding: string;
    clen: string;
    url: string;
    resolution: string;
    quality: string;
  };

  type Invidious = {
    adaptiveFormats: AudioStream[];
    recommendedVideos: {
      title: string;
      author: string;
      lengthSeconds: number;
      authorUrl: string;
      videoId: string;
      authorId: string;
    }[];
    title: string;
    captions: Record<"url" | "label" | "language_code", string>[];
    author: string;
    lengthSeconds: number;
    authorId: string;
    liveNow: boolean;
    proxy?: string;
    genre?: string;
    viewCount?: number;
    likeCount?: number;
    published?: number;
    authorVerified?: boolean;
    aiMade?: boolean;
  };

  type RecommendedVideo = Invidious["recommendedVideos"][number];
}
