import type { AlbumDetails, Track } from "@/shared/contracts";
import { isAbortError } from "@/shared/utils/abort";
import { sameArtistName } from "@/shared/media/artistIdentity";

const titleKey = (title: string) => title.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");

/** Fill holes without dropping or reordering the rows from the main catalog. */
export function fillUnavailableAlbumTracks(tracks: Track[], alternatives: Track[]): Track[] {
  const used = new Set(tracks.filter(track => !track.catalogUnavailable).map(track => track.id));
  const playable = alternatives.filter(track => !track.catalogUnavailable && track.durationMs > 0);
  return tracks.map(track => {
    if (!track.catalogUnavailable) return track;
    const available = playable.filter(candidate => !used.has(candidate.id));
    const exact = available.find(candidate => candidate.id === track.id.replace(/^unavailable:/, ""));
    const matches = new Map(available.filter(candidate => titleKey(candidate.title) === titleKey(track.title) &&
      (!track.durationMs || Math.abs(candidate.durationMs - track.durationMs) <= 3000) &&
      candidate.artists.some(credit => track.artists.some(artist => sameArtistName(credit.name, artist.name))))
      .map(candidate => [candidate.id, candidate]));
    const recording = exact ?? (matches.size === 1 ? matches.values().next().value : undefined);
    if (!recording) return track;
    used.add(recording.id);
    return { ...recording, album: track.album ?? recording.album, cover: track.cover ?? recording.cover,
      explicit: track.explicit ?? recording.explicit };
  });
}

/** A failed/shorter optional fallback must not erase a playable album. */
export async function loadAlbumWithFallback(
  client: () => Promise<AlbumDetails>,
  server: () => Promise<AlbumDetails>,
  timeoutMs = 4000,
): Promise<AlbumDetails> {
  let album: AlbumDetails;
  try {
    album = await client();
  } catch (error) {
    if (isAbortError(error)) throw error;
    return server();
  }
  const playable = album.tracks.filter(track => !track.catalogUnavailable).length;
  if (playable > 0 && playable === album.tracks.length && (!album.trackCount || playable >= album.trackCount)) return album;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fallback = await Promise.race([
      server(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    if (!fallback || fallback.id !== album.id) return album;
    const tracks = fillUnavailableAlbumTracks(album.tracks, fallback.tracks);
    const recovered = tracks.filter(track => !track.catalogUnavailable).length;
    const fallbackPlayable = fallback.tracks.filter(track => !track.catalogUnavailable).length;
    if (fallback.tracks.length >= album.tracks.length && fallbackPlayable > recovered) return fallback;
    return recovered > playable ? { ...album, tracks } : album;
  } catch (error) {
    if (isAbortError(error) || !album.tracks.length) throw error;
    return album;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
