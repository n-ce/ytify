import { openSubView, setStore, store } from "@stores";
import {
  albumToListItem,
  fetchAlbum,
  fetchArtist,
  fetchPlaylist,
  fetchSongsByGenre,
  fetchTopSongs,
  getCoverArtUrl,
  songToTrackItem,
} from "./client";
import { loadNavidromeConfig, parseNdId } from "./config";

export async function loadNavidromeList(ndId: string): Promise<void> {
  const parsed = parseNdId(ndId);
  if (!parsed) return;

  const cfg = loadNavidromeConfig();
  setStore((s) => {
    s.list.isLoading = true;
    s.list.hasContinuation = false;
    s.list.isShared = false;
    s.list.isSortable = false;
    s.list.isSubscribed = false;
    s.list.id = ndId;
    s.list.url = ndId;
    s.list.artistAlbums = [];
    s.list.artistEps = [];
    s.list.list = [];
    if (parsed.kind === "album") {
      s.list.type = "album";
    } else if (parsed.kind === "artist") {
      s.list.type = "channels";
    } else {
      s.list.type = "playlists";
    }
  });

  try {
    if (parsed.kind === "album") {
      const album = await fetchAlbum(parsed.rawId);
      if (!album) throw new Error("Album not found");
      const sortedSongs = [...(album.song || [])].sort(
        (a, b) =>
          (a.discNumber || 1) - (b.discNumber || 1) ||
          (a.track || 0) - (b.track || 0),
      );
      setStore((s) => {
        s.list.name = album.name;
        s.list.author = album.artist || "";
        s.list.img = getCoverArtUrl(album.coverArt || album.id, 720, cfg);
        s.list.type = "album";
        s.list.list = sortedSongs.map((song) => ({
          ...songToTrackItem(song, cfg),
          context: { src: "navidrome", id: album.name },
        }));
      });
    } else if (parsed.kind === "artist") {
      const artist = await fetchArtist(parsed.rawId);
      if (!artist) throw new Error("Artist not found");
      const topSongs = await fetchTopSongs(artist.name, 50).catch(() => []);
      setStore((s) => {
        s.list.name = artist.name;
        s.list.author = artist.name;
        s.list.img = getCoverArtUrl(artist.coverArt || artist.id, 360, cfg);
        s.list.type = "channels";
        s.list.artistAlbums = (artist.album || []).map((a) =>
          albumToListItem(a, cfg),
        );
        s.list.list = topSongs.map((song) => ({
          ...songToTrackItem(song, cfg),
          context: { src: "navidrome", id: artist.name },
        }));
      });
    } else if (parsed.kind === "playlist") {
      const playlist = await fetchPlaylist(parsed.rawId);
      if (!playlist) throw new Error("Playlist not found");
      setStore((s) => {
        s.list.name = playlist.name;
        s.list.author = playlist.owner || "Navidrome";
        s.list.img = getCoverArtUrl(playlist.coverArt || playlist.id, 720, cfg);
        s.list.type = "playlists";
        s.list.list = (playlist.entry || []).map((song) => ({
          ...songToTrackItem(song, cfg),
          context: { src: "navidrome", id: playlist.name },
        }));
      });
    } else if (parsed.kind === "genre") {
      const songs = await fetchSongsByGenre(parsed.rawId, 200);
      setStore((s) => {
        s.list.name = parsed.rawId;
        s.list.author = "Navidrome Genre";
        s.list.img = "";
        s.list.type = "playlists";
        s.list.list = songs.map((song) => ({
          ...songToTrackItem(song, cfg),
          context: { src: "navidrome", id: parsed.rawId },
        }));
      });
    }
  } catch (err) {
    setStore((s) => {
      s.snackbar = err instanceof Error ? err.message : "Failed to load list";
    });
    if (store.nav.active === "list") {
      openSubView("navidrome");
    }
  } finally {
    setStore((s) => {
      s.list.isLoading = false;
    });
  }
}
