import { isBrowserRuntime } from "@/shared/platform/browser";
import { isAbortError } from "@/shared/utils/abort";
import { canonicalArtistId, sameArtistName, uniqueArtistId } from "@/shared/media/artistIdentity";
import { getInvidiousTrack, getInvidiousRadio } from "./invidiousFallback";
import { isMusicVideo, parsePlayCount } from "./innertubeTrackMapper";
import { findFirst } from "@/shared/utils/json";
import { getText } from "./innertubeJson";
import type {
  AlbumDetails,
  ArtistDetails,
  CatalogPlaylistDetails,
  RadioResponse,
  SearchResult,
  SearchType,
  Track,
  TrackDetails,
} from "@/shared/contracts";
import { InnertubeError, postInnertube, YOUTUBE_WEB_PROFILE } from "./innertubeClient";
import { releaseDateFromTrackPage } from "./innertubeReleaseDate";
import {
  getArtistReleaseBrowses,
  getArtistTopSongsBrowse,
  getGridContinuation,
  mapInnertubeArtistDetails,
  mapReleaseGrid,
  type BrowseRef,
} from "./innertubeArtistMapper";
import type { ArtistAlbum, ArtistRelease } from "@/shared/contracts";
import {
  mapInnertubeAlbumDetails,
  mapInnertubeBrowseTracks,
} from "./innertubeCollectionMapper";
import { getQueueItems, getTrackItem, mapInnertubeRadioTrack, mapInnertubeTrackDetails } from "./innertubeQueueMapper";
import { searchCatalog } from "./innertubeSearch";
import { isVideoTrack } from "@/shared/media/isVideoTrack";
import { resolveAlbumAudioTracks } from "./albumAudioTracks";
import { getAppleCatalogAlbum, isAppleReleaseId, supplementArtistAlbums } from "./appleReleaseCatalog";
import { learnOfficialArtistName } from "./artistDisplayName";
import { soundcloudCatalog } from "@/shared/media/soundcloud";
import { fetchYoutubePlaylist } from "@/shared/media/youtube/playlist/youtubePlaylist";
import { getKnownSingleTrack } from "./knownSingleTracks";

export interface RadioOptions {
  k?: number;
  signal?: AbortSignal;
}

const DEFAULT_RADIO_SIZE = 25;
const MAX_ALBUM_TRACK_PAGES = 20;

// YouTube Music's artist shelf omits these releases in some regions even
// though the official album pages still contain the individual recordings.
const verifiedArtistAlbumIds: Readonly<Record<string, readonly string[]>> = {
  UCZOPr9ufsJ_KWEdUMXyEE6g: [
    "MPREb_EcjgDBnP6g2", // ГРАЙ, [МАРКУ]
    "MPREb_2LjSNdCBqcd", // РЕБЕЛІЯ [1991]
    "MPREb_s2NHbPlCMzt", // PAX ROMANA
    "MPREb_8SljicktkFd", // Ти [Романтика]
  ],
};

function browse(browseId: string, params?: string, signal?: AbortSignal): Promise<unknown> {
  return postInnertube("browse", { browseId, ...(params ? { params } : {}) }, { signal });
}

function next(body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  return postInnertube("next", body, { signal });
}

function notFound(entity: string): InnertubeError {
  return new InnertubeError(`${entity} was not found.`, 404);
}

async function getTrack(trackId: string, signal?: AbortSignal): Promise<TrackDetails> {
  if (isBrowserRuntime()) return getInvidiousTrack(trackId.replace(/^yt:/, ""), signal);
  const fromNext = await next({ videoId: trackId }, signal)
    .then((body) => mapInnertubeTrackDetails(getTrackItem(body, trackId)))
    .catch(() => null);
  if (fromNext) return fromNext;

  const searched = await searchCatalog(trackId, "track", signal).catch(() => []);
  const match = searched.find((item) => item.id === trackId);
  if (match?.type === "track") {
    const { type: _type, viewer: _viewer, ...track } = match;
    return track;
  }
  throw notFound("Track");
}

async function getRadio(trackId: string, options: RadioOptions = {}): Promise<RadioResponse> {
  if (isBrowserRuntime()) return { items: await getInvidiousRadio(trackId.replace(/^yt:/, ""), options.k ?? DEFAULT_RADIO_SIZE, options.signal) };
  let queue = getQueueItems(await next({ videoId: trackId, playlistId: `RDAMVM${trackId}` }, options.signal));
  if (queue.length === 0) {
    queue = getQueueItems(await next({ videoId: trackId }, options.signal));
  }
  const limit = options.k ?? DEFAULT_RADIO_SIZE;
  const items: Track[] = [];
  for (const raw of queue) {
    // songs only: radio, mixes and My Vibe skip music videos and uploads
    if (isMusicVideo(raw)) continue;
    const track = mapInnertubeRadioTrack(raw);
    if (track) items.push(track);
    if (items.length >= limit) break;
  }
  return { items };
}

async function getAlbum(albumId: string, signal?: AbortSignal): Promise<AlbumDetails> {
  let body = await browse(albumId, undefined, signal);
  const album = mapInnertubeAlbumDetails(albumId, body);
  if (!album) throw notFound("Album");
  const tracks = [...album.tracks];
  const seen = new Set(tracks.map((track) => track.id));
  const seenTokens = new Set<string>();

  // Album browse results can be paginated. Rendering just the initial browse
  // response silently dropped the rest of the album on mobile and desktop.
  for (let page = 0; page < MAX_ALBUM_TRACK_PAGES; page++) {
    const token = getGridContinuation(body);
    if (!token || seenTokens.has(token)) break;
    seenTokens.add(token);
    try {
      body = await postInnertube("browse", { continuation: token }, { signal });
    } catch (error) {
      if (isAbortError(error) || signal?.aborted || !tracks.length) throw error;
      break;
    }
    const nextTracks = mapInnertubeBrowseTracks(body, album.artists, true);
    for (const track of nextTracks) {
      if (seen.has(track.id)) continue;
      seen.add(track.id);
      tracks.push({
        ...track,
        cover: album.cover ?? track.cover,
        album: track.album ?? { id: albumId, title: album.title },
      });
    }
  }

  album.tracks = await resolveAlbumAudioTracks(tracks, signal, true);
  if (!album.tracks.some(track => !track.catalogUnavailable)) {
    const officialTrack = getKnownSingleTrack(album);
    if (officialTrack) album.tracks = [officialTrack];
  }
  return album;
}

async function getAlbumReleaseInfo(id: string, signal?: AbortSignal) {
  const album = mapInnertubeAlbumDetails(id, await browse(id, undefined, signal));
  return { releaseDate: album?.releaseDate, firstTrackId: album?.tracks.find(track => !isVideoTrack(track))?.id };
}

async function getTrackReleaseDate(videoId: string, signal?: AbortSignal): Promise<string | undefined> {
  const body = await postInnertube("next", { videoId: videoId.replace(/^yt:/, "") }, {
    profile: YOUTUBE_WEB_PROFILE,
    signal,
  });
  return releaseDateFromTrackPage(body);
}

async function getTrackPlayCount(trackId: string, signal: AbortSignal): Promise<number | undefined> {
  const videoId = trackId.replace(/^yt:/, "");
  if (!/^[\w-]{11}$/.test(videoId)) return undefined;
  if (isBrowserRuntime()) return (await getInvidiousTrack(videoId, signal)).plays;
  const body = await postInnertube("next", { videoId }, { profile: YOUTUBE_WEB_PROFILE, signal });
  const count = findFirst(body, "videoViewCountRenderer");
  return parsePlayCount(getText(count?.viewCount))
    ?? parsePlayCount(getText(findFirst(body, "videoDescriptionHeaderRenderer")?.views))
    ?? parsePlayCount(getText(count?.shortViewCount));
}

async function getPlaylist(playlistId: string, signal?: AbortSignal): Promise<CatalogPlaylistDetails> {
  return fetchYoutubePlaylist(playlistId, signal);
}

const MAX_RELEASE_PAGES = 8;

/** walks a "see all" release grid through its continuations */
async function loadAllReleases(
  ref: BrowseRef,
  kind: "albums" | "singles",
  signal?: AbortSignal,
): Promise<{ albums: ArtistAlbum[]; singles: ArtistRelease[] }> {
  const albums: ArtistAlbum[] = [];
  const singles: ArtistRelease[] = [];
  const seenTokens = new Set<string>();
  let body = await browse(ref.browseId, ref.params, signal);
  for (let page = 0; page < MAX_RELEASE_PAGES; page++) {
    const mapped = mapReleaseGrid(body, kind);
    albums.push(...mapped.albums);
    singles.push(...mapped.singles);
    const token = getGridContinuation(body);
    if (!token || seenTokens.has(token)) break;
    seenTokens.add(token);
    try {
      body = await postInnertube("browse", { continuation: token }, { signal });
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error;
      break;
    }
  }
  return { albums, singles };
}

function mergeReleases<T extends { id: string }>(primary: T[], extra: T[]): T[] {
  const seen = new Set(primary.map((r) => r.id));
  return [...primary, ...extra.filter((r) => !seen.has(r.id) && seen.add(r.id))];
}

function mergeArtistTracks(...groups: Track[][]): Track[] {
  const tracks = new Map<string, Track>();
  const ids = new Set<string>();
  for (const track of groups.flat()) {
    if (isVideoTrack(track)) continue;
    const title = track.title.toLocaleLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
    const artists = track.artists.map((artist) => artist.name.toLocaleLowerCase().replace(/ё/g, "е")).sort().join("|");
    const key = `${title}:${artists}`;
    if (!title) continue;
    const previous = tracks.get(key);
    if (!previous && !ids.has(track.id)) {
      tracks.set(key, track);
      ids.add(track.id);
    }
    else if (previous?.id === track.id && previous.plays === undefined && track.plays !== undefined) {
      tracks.set(key, { ...previous, plays: track.plays });
    }
  }
  return [...tracks.values()];
}

async function loadAllTopSongs(
  ref: BrowseRef,
  fallbackArtists: { id: string; name: string }[],
  signal?: AbortSignal,
): Promise<Track[]> {
  const pages: Track[][] = [];
  const seenTokens = new Set<string>();
  let body = await browse(ref.browseId, ref.params, signal);
  for (let page = 0; page < 12; page++) {
    pages.push(mapInnertubeBrowseTracks(body, fallbackArtists, true));
    const token = getGridContinuation(body);
    if (!token || seenTokens.has(token)) break;
    seenTokens.add(token);
    try {
      body = await postInnertube("browse", { continuation: token }, { signal });
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error;
      break;
    }
  }
  return mergeArtistTracks(...pages);
}

async function loadArtistReleaseTracks(releases: { id: string }[], signal?: AbortSignal): Promise<Track[]> {
  const result: Track[][] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < releases.length) {
      const release = releases[cursor++];
      try {
        const details = mapInnertubeAlbumDetails(release.id, await browse(release.id, undefined, signal));
        result.push(details?.tracks ?? []);
      } catch {
        result.push([]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, releases.length) }, worker));
  return result.flat();
}

async function getArtistDiscographyTracks(
  releaseIds: string[],
  artist: { id: string; name: string },
  signal: AbortSignal,
  onProgress: (tracks: Track[]) => void,
): Promise<void> {
  const result: Track[][] = [];
  let cursor = 0;
  let published = 0;
  const worker = async () => {
    while (cursor < releaseIds.length) {
      signal.throwIfAborted();
      const index = cursor++;
      const id = releaseIds[index];
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      try {
        const album = await (isAppleReleaseId(id) ? getAppleCatalogAlbum(id, requestSignal) : getAlbum(id, requestSignal));
        result[index] = album.tracks.filter(track => !track.catalogUnavailable && track.artists.some(credit =>
          canonicalArtistId(credit.id) === artist.id || sameArtistName(credit.name, artist.name),
        ));
      } catch {
        signal.throwIfAborted();
        result[index] = [];
      }
      signal.throwIfAborted();
      const start = published;
      while (result[published]) published++;
      if (published > start) {
        onProgress(mergeArtistTracks(...result.slice(0, published)));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, releaseIds.length) }, worker));
}

async function loadArtist(artistId: string, signal?: AbortSignal, onPreview?: (artist: ArtistDetails) => void): Promise<ArtistDetails | null> {
  const body = await browse(artistId, undefined, signal);
  const artist = mapInnertubeArtistDetails(artistId, body);
  if (!artist) return null;
  const preview = { ...artist, tracks: artist.tracks.filter(track => !isVideoTrack(track)) };
  onPreview?.(preview);
  const displayName = onPreview
    ? learnOfficialArtistName(artistId, artist.name, body, signal).then(changed => {
        if (changed && !signal?.aborted) onPreview(preview);
      }).catch(() => {})
    : Promise.resolve();
  const topSongs = getArtistTopSongsBrowse(body);
  const releaseRefs = getArtistReleaseBrowses(body);
  const [allTracks, allAlbums, allSingles, verifiedReleases] = await Promise.all([
    topSongs
      ? loadAllTopSongs(topSongs, [{ id: artist.id, name: artist.name }], signal).catch(() => [])
      : Promise.resolve([]),
    releaseRefs.albums ? loadAllReleases(releaseRefs.albums, "albums", signal).catch(() => null) : Promise.resolve(null),
    releaseRefs.singles ? loadAllReleases(releaseRefs.singles, "singles", signal).catch(() => null) : Promise.resolve(null),
    Promise.all((verifiedArtistAlbumIds[canonicalArtistId(artist.id)] ?? []).map(async id => {
      try {
        const album = mapInnertubeAlbumDetails(id, await browse(id, undefined, signal));
        return album?.artists.some(credit => canonicalArtistId(credit.id) === canonicalArtistId(artist.id) ||
          sameArtistName(credit.name, artist.name)) ? [album] : [];
      } catch {
        return [];
      }
    })).then(results => results.flat()),
  ]);
  // Artist pages can omit the Top songs shelf (or its browse endpoint can
  // stop resolving) while still returning the artist header and releases.
  // In that case, recover songs from catalog search, keeping only tracks
  // whose credited artist matches this artist.
  const releases = mergeReleases(
    [...(artist.albums ?? []), ...(allAlbums?.albums ?? [])],
    [...(artist.singles ?? []), ...(allAlbums?.singles ?? []), ...(allSingles?.albums ?? []), ...(allSingles?.singles ?? [])],
  );
  let tracks = mergeArtistTracks(allTracks, artist.tracks, ...verifiedReleases.map(release => release.tracks));
  const searchedTracks = await searchCatalog(artist.name, "track", signal).catch(() => []);
  const matchingSearchTracks = searchedTracks.flatMap((item) => {
    if (item.type !== "track") return [];
    if (!item.artists.some((credit) =>
      credit.id && credit.id !== "unknown"
        ? canonicalArtistId(credit.id) === canonicalArtistId(artist.id)
         : (artist.name.trim().length > 3 || (artist.verified && artist.name.trim().length === 3)) &&
           sameArtistName(credit.name, artist.name),
    )) return [];
    const { type: _type, viewer: _viewer, ...track } = item;
    return [track];
  });
  tracks = mergeArtistTracks(tracks, matchingSearchTracks);

  // Sparse artist catalogs often have only one or two top-song entries. Load
  // every discovered release (with bounded concurrency) so their full tracklists
  // appear on the artist page and can be played as one queue.
  if (tracks.length < 30 && releases.length > 0) {
    tracks = mergeArtistTracks(tracks, await resolveAlbumAudioTracks(await loadArtistReleaseTracks(releases, signal), signal));
  }

  if (tracks.length < 30 && artist.name.trim().length > 3) {
    const soundcloudTracks = await soundcloudCatalog.search(artist.name, 30, signal).catch(() => []);
    tracks = mergeArtistTracks(
      tracks,
      soundcloudTracks.filter((track) =>
        track.artists.some((credit) => sameArtistName(credit.name, artist.name)),
      ),
    );
  }
  // a grid is one kind of release; anything the label sorts the other way stays in its shelf
  const verifiedAlbums = verifiedReleases.map(({ tracks: albumTracks, ...album }) => ({
    ...album, trackCount: album.trackCount ?? albumTracks.length,
  }));
  const albums = mergeReleases<ArtistAlbum>(verifiedAlbums, [
    ...artist.albums, ...(allAlbums?.albums ?? []), ...(allSingles?.albums ?? []),
  ]);
  const singles = mergeReleases(
    artist.singles,
    [...(allSingles?.singles ?? []), ...(allAlbums?.singles ?? [])],
  );
  const completeAlbums = artist.verified
    ? await supplementArtistAlbums(albums, artist.name, signal).catch(() => albums)
    : albums;
  if (tracks.length < 5) {
    const supplemental = completeAlbums.filter(album => isAppleReleaseId(album.id)).slice(0, 3);
    const recovered = await Promise.all(supplemental.map(async album => {
      try {
        const details = await getAppleCatalogAlbum(album.id, signal);
        if (!details.artists.some(credit => sameArtistName(credit.name, artist.name))) return [];
        return details.tracks.filter(track => !track.catalogUnavailable);
      } catch {
        return [];
      }
    }));
    tracks = mergeArtistTracks(tracks, ...recovered);
  }
  await displayName;
  return {
    ...artist,
    tracks,
    albums: completeAlbums,
    singles,
  };
}

async function getArtistImage(artistId: string, signal?: AbortSignal): Promise<string | undefined> {
  return mapInnertubeArtistDetails(artistId, await browse(artistId, undefined, signal))?.cover?.url;
}

async function getArtistReleaseShelves(artistId: string, signal?: AbortSignal): Promise<ArtistDetails> {
  const artist = mapInnertubeArtistDetails(artistId, await browse(artistId, undefined, signal));
  if (!artist) throw notFound("Artist");
  return artist;
}

async function getArtist(artistId: string, signal?: AbortSignal, onPreview?: (artist: ArtistDetails) => void): Promise<ArtistDetails> {
  const direct = await loadArtist(artistId, signal, onPreview).catch(() => null);
  if (direct) return direct;
  const searched = await searchCatalog(artistId, "artist", signal).catch(() => []);
  const matchId = uniqueArtistId(searched, artistId);
  if (matchId && matchId !== artistId) {
    const resolved = await loadArtist(matchId, signal);
    if (resolved && sameArtistName(resolved.name, artistId)) return resolved;
  }
  throw notFound("Artist");
}

function search(query: string, type: SearchType = "all", signal?: AbortSignal): Promise<SearchResult[]> {
  return searchCatalog(query, type, signal);
}

export const innertubeCatalog = {
  search,
  getArtist,
  getArtistImage,
  getArtistReleaseShelves,
  getArtistDiscographyTracks,
  getAlbum,
  getAlbumReleaseInfo,
  getPlaylist,
  getTrack,
  getTrackReleaseDate,
  getTrackPlayCount,
  getRadio,
};
