import { withDeadline } from "@/shared/utils/deadline";
import { innertubeCatalog } from "@/shared/media/innertube";
import { loadAlbumWithFallback } from "./albumFallback";
import { loadArtistWithFallback, mergeArtistDetails } from "./artistFallback";
import { isSoundCloudCatalogId, isSoundCloudUrl, resolveSoundCloudUrl, soundcloudCatalog } from "@/shared/media/soundcloud";
import { audiusCatalog, isAudiusId } from "@/shared/media/audius";
import { isAbortError } from "@/shared/utils/abort";
import { log } from "@/shared/utils/logger";
import { isVideoTrack } from "@/shared/media/isVideoTrack";
import { appleArtistIdFromUrl, getAppleCatalogAlbum, getAppleCatalogArtist, isAppleArtistId, isAppleReleaseId, searchAppleArtists } from "@/shared/media/innertube/appleReleaseCatalog";
import { sameArtistName } from "@/shared/media/artistIdentity";
import type {
  AlbumDetails,
  ArtistDetails,
  CatalogPlaylistDetails,
  RadioResponse,
  SearchResponse,
  SearchType,
  Track,
  TrackDetails,
} from "@/shared/contracts";

export function isClientCatalogId(id: string): boolean {
  return !isSoundCloudCatalogId(id) && !isAudiusId(id);
}

const norm = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function mergeSearchSources(items: SearchResponse["items"], soundcloud: Track[], audius: Track[], type: SearchType): SearchResponse["items"] {
  const seen = new Set(items.map(item => `${item.type}:${item.id}`));
  const add = (tracks: Track[]) => tracks.filter(track => {
    const key = `track:${track.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(track => ({ ...track, type: "track" as const }));
  // The same song from a different provider is useful when one source is
  // unavailable. Do not hide SoundCloud because YouTube found enough tracks.
  const sc = add(soundcloud).slice(0, type === "all" ? 10 : 15);
  const names = new Set([...items, ...sc].flatMap(item =>
    item.type === "track" ? [norm(`${item.title} ${item.artists.map(artist => artist.name).join(" ")}`)] : []));
  return [...items, ...sc, ...add(audius.filter(track => !names.has(norm(`${track.title} ${track.artists.map(artist => artist.name).join(" ")}`)))).slice(0, 5)];
}

async function preferClient<T>(label: string, client: () => Promise<T>, server: () => Promise<T>): Promise<T> {
  try {
    return await client();
  } catch (error) {
    if (isAbortError(error)) throw error;
    log("yellow", "catalog", `${label} failed on client, using server fallback`, error);
    return server();
  }
}

const SNAPSHOT_TIMEOUT_MS = 4000;

async function resolveSnapshot(id: string): Promise<Track | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SNAPSHOT_TIMEOUT_MS);
  const catalog = isSoundCloudCatalogId(id) ? soundcloudCatalog : isAudiusId(id) ? audiusCatalog : innertubeCatalog;
  try {
    const details = await catalog.getTrack(id, controller.signal);
    return {
      // keep the id the caller asked for: the server files a like under the
      // snapshot id, and the heart is looked up by the playing track's id, so
      // a canonicalised id here makes the like vanish on the next refetch
      id,
      title: details.title,
      artists: details.artists,
      durationMs: details.durationMs,
      ...(details.album ? { album: details.album } : {}),
      ...(details.cover ? { cover: details.cover } : {}),
      ...(details.explicit !== undefined ? { explicit: details.explicit } : {}),
    };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export const clientCatalog = {
  resolveSnapshot,

  async search(query: string, type: SearchType, server: () => Promise<SearchResponse>): Promise<SearchResponse> {
    if (appleArtistIdFromUrl(query)) return { items: await searchAppleArtists(query) };
    if (isSoundCloudUrl(query)) return { items: await resolveSoundCloudUrl(query, type).catch(() => []) };
    const mixed = type === "all" || type === "track";
    const [main, sc, audius] = await Promise.allSettled([
      preferClient("search", async () => ({ items: await innertubeCatalog.search(query, type) }), server),
      mixed ? soundcloudCatalog.search(query, 15) : Promise.resolve([]),
      mixed ? audiusCatalog.search(query, 8) : Promise.resolve([]),
    ]);
    if (main.status === "rejected" && (!mixed || (sc.status === "rejected" && audius.status === "rejected"))) throw main.reason;
    const items = (main.status === "fulfilled" ? main.value.items : []).filter(item => item.type !== "track" || !isVideoTrack(item));
    const short = /^[aа]\d+$/iu.test(query.trim());
    if ((type === "artist" && !items.some(item => item.type === "artist" && sameArtistName(item.name, query))) ||
      ((type === "all" || type === "artist") && short)) {
      const supplemental = await searchAppleArtists(query).catch(() => []);
      if (supplemental.length) items.unshift(...supplemental);
    }
    return { items: mergeSearchSources(items, sc.status === "fulfilled" ? sc.value : [], audius.status === "fulfilled" ? audius.value : [], type) };
  },

  getTrack(id: string, server: () => Promise<TrackDetails>): Promise<TrackDetails> {
    if (isSoundCloudCatalogId(id)) return soundcloudCatalog.getTrack(id);
    if (isAudiusId(id)) return audiusCatalog.getTrack(id);
    return preferClient("track", () => innertubeCatalog.getTrack(id), server);
  },

  getRadio(id: string, k: number | undefined, server: () => Promise<RadioResponse>): Promise<RadioResponse> {
    if (isSoundCloudCatalogId(id)) return soundcloudCatalog.getRadio(id, k);
    if (isAudiusId(id)) return audiusCatalog.getRadio(id, k);
    return preferClient("radio", () => innertubeCatalog.getRadio(id, { k }), server);
  },

  getAlbum(id: string, server: () => Promise<AlbumDetails>): Promise<AlbumDetails> {
    if (isSoundCloudCatalogId(id)) return soundcloudCatalog.getAlbum(id);
    if (isAppleReleaseId(id)) return getAppleCatalogAlbum(id);
    return loadAlbumWithFallback(() => innertubeCatalog.getAlbum(id), async () => {
      const album = await server();
      return { ...album, tracks: album.tracks.filter(track => !isVideoTrack(track)) };
    });
  },

  async getArtistImage(id: string): Promise<string | undefined> {
    if (isSoundCloudCatalogId(id)) return soundcloudCatalog.getArtistImage(id).catch(() => undefined);
    return innertubeCatalog.getArtistImage(id).catch(() => undefined);
  },

  getArtist(id: string, server: () => Promise<ArtistDetails>, onPreview?: (artist: ArtistDetails) => void): Promise<ArtistDetails> {
    if (isSoundCloudCatalogId(id)) return soundcloudCatalog.getArtist(id);
    if (isAppleArtistId(id)) return getAppleCatalogArtist(id);
    let clientPreview: ArtistDetails | undefined;
    let fallbackPreview: ArtistDetails | undefined;
    const publishClient = (artist: ArtistDetails) => {
      clientPreview = artist;
      onPreview?.(fallbackPreview ? mergeArtistDetails(artist, fallbackPreview) : artist);
    };
    return loadArtistWithFallback(async () => {
      try {
        return await withDeadline(25_000, undefined, signal => innertubeCatalog.getArtist(id, signal, artist => {
          if (!signal.aborted) publishClient(artist);
        }));
      } catch (error) {
        if (clientPreview && !isAbortError(error)) return clientPreview;
        throw error;
      }
    }, async () => {
      const artist = await server();
      return { ...artist, tracks: artist.tracks.filter(track => !isVideoTrack(track)) };
    }, 4000, artist => {
      if (artist.id !== id) return;
      fallbackPreview = artist;
      onPreview?.(clientPreview ? mergeArtistDetails(clientPreview, artist) : artist);
    });
  },

  getPlaylist(id: string, server: () => Promise<CatalogPlaylistDetails>): Promise<CatalogPlaylistDetails> {
    if (isSoundCloudCatalogId(id)) return soundcloudCatalog.getPlaylist(id);
    return preferClient("playlist", async () => {
      const playlist = await innertubeCatalog.getPlaylist(id);
      if (!playlist.tracks.length) throw new Error("YouTube returned playlist metadata without tracks");
      return playlist;
    }, async () => {
      const playlist = await server();
      if (/^(?:VL|PL|OLAK5uy_)/.test(id) && !playlist.tracks.length) throw new Error("YouTube playlist tracks could not be loaded");
      return playlist;
    });
  },
};
