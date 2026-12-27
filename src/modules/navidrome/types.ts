export type NavidromeTranscodeFormat = "raw" | "opus" | "mp3" | "aac";

export type NavidromeEntityTab =
  | "albums"
  | "audio"
  | "artists"
  | "playlists"
  | "genres"
  | "starred"
  | "history";

export type NavidromeAlbumSort =
  "recent" | "played" | "frequent" | "random" | "name" | "artist" | "year";

export type NavidromeAudioSort =
  | "recent"
  | "frequent"
  | "name"
  | "artist"
  | "album"
  | "duration"
  | "bitrate"
  | "year";

export type NavidromeArtistSort = "name" | "albums";

export interface NavidromeConfig {
  url: string;
  username: string;
  salt: string;
  token: string;
  transcodeFormat: NavidromeTranscodeFormat;
  maxBitRate: number; // 0 = auto (match ytify quality when transcoded)
  scrobble: boolean;
  showFormatBadge: boolean;
  lastIndexedAt: number;
  serverVersion: string;
  serverType: string;
  openSubsonic: boolean;
  lastTab?: NavidromeEntityTab;
  lastCodec?: string;
}

export interface SubsonicSong {
  id: string;
  parent?: string;
  title: string;
  album?: string;
  albumId?: string;
  artist?: string;
  artistId?: string;
  coverArt?: string;
  duration?: number;
  bitRate?: number;
  bitDepth?: number;
  samplingRate?: number;
  channelCount?: number;
  size?: number;
  suffix?: string;
  contentType?: string;
  track?: number;
  discNumber?: number;
  year?: number;
  genre?: string;
  playCount?: number;
  starred?: string;
  created?: string;
  played?: string;
  userRating?: number;
}

export interface SubsonicAlbum {
  id: string;
  name: string;
  artist?: string;
  artistId?: string;
  coverArt?: string;
  songCount?: number;
  duration?: number;
  year?: number;
  genre?: string;
  playCount?: number;
  starred?: string;
  created?: string;
  played?: string;
  userRating?: number;
}

export interface SubsonicArtist {
  id: string;
  name: string;
  coverArt?: string;
  albumCount?: number;
  starred?: string;
  artistImageUrl?: string;
}

export interface SubsonicPlaylist {
  id: string;
  name: string;
  comment?: string;
  owner?: string;
  songCount?: number;
  duration?: number;
  coverArt?: string;
  created?: string;
  changed?: string;
  public?: boolean;
}

export interface SubsonicGenre {
  value: string;
  songCount: number;
  albumCount: number;
}

export interface SubsonicStructuredLyricLine {
  start?: number;
  value: string;
}

export interface SubsonicStructuredLyrics {
  displayArtist?: string;
  displayTitle?: string;
  lang?: string;
  synced?: boolean;
  line?: SubsonicStructuredLyricLine[];
}

export interface IndexedNavidromeTrack {
  id: string; // raw Subsonic song id
  title: string;
  artist: string;
  artistId: string;
  album: string;
  albumId: string;
  coverArt: string;
  duration: number;
  codec: string; // normalized lowercase e.g. "opus", "flac", "mp3", "aac", "wav", "ogg"
  suffix: string;
  contentType: string;
  bitRate: number;
  bitDepth: number;
  samplingRate: number;
  size: number;
  year: number;
  genre: string;
  track: number;
  discNumber: number;
  playCount: number;
  starred: boolean;
  createdAt: number;
  isHiRes: boolean;
}

export interface IndexedNavidromeAlbum {
  id: string; // raw Subsonic album id
  name: string;
  artist: string;
  artistId: string;
  coverArt: string;
  songCount: number;
  duration: number;
  year: number;
  genre: string;
  playCount: number;
  starred: boolean;
  createdAt: number;
  playedAt: number;
  codecs: string[];
  hasHiRes: boolean;
}

export interface IndexedNavidromeArtist {
  id: string; // raw Subsonic artist id
  name: string;
  coverArt: string;
  albumCount: number;
  starred: boolean;
  codecs: string[];
  hasHiRes: boolean;
}

export interface CodecFacet {
  key: string;
  label: string;
  count: number;
}

export interface IndexProgress {
  phase: "tracks" | "albums" | "artists" | "meta" | "done";
  tracks: number;
  albums: number;
  artists: number;
}

export interface NdParsedId {
  kind: "track" | "album" | "artist" | "playlist" | "genre";
  rawId: string;
}

export const PRIMARY_CODECS = [
  "opus",
  "flac",
  "mp3",
  "aac",
  "wav",
  "ogg",
] as const;

export const CODEC_LABELS: Record<string, string> = {
  opus: "OPUS",
  flac: "FLAC",
  mp3: "MP3",
  aac: "AAC",
  m4a: "M4A",
  alac: "ALAC",
  wav: "WAV",
  ogg: "OGG",
  aiff: "AIFF",
  ape: "APE",
  wv: "WV",
  dsf: "DSF",
  dff: "DFF",
  wma: "WMA",
};
