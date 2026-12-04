import { api } from "@/shared/api";
import { sameArtistName } from "@/shared/media/artistIdentity";
import type { AlbumDetails } from "@/shared/contracts";
import { isAppleReleaseId } from "@/shared/media/innertube/appleReleaseCatalog";
import { getKnownSingleTrack } from "@/shared/media/innertube/knownSingleTracks";

const key = (title: string) => title.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase()
  .replace(/[\u201c\u201d]/g, '"').replace('(from "zootropolis 2")', '(from "zootopia 2")');

export function isVerifiedRelease(album: AlbumDetails, id: string, title?: string | null, artistName?: string | null): boolean {
  if (album.id !== id || (title && key(album.title) !== key(title))) return false;
  // These release IDs come directly from the artist's Apple discography.
  if (!artistName || isAppleReleaseId(id)) return true;
  return [...album.artists, ...album.tracks.flatMap(track => track.artists)]
    .some(credit => sameArtistName(credit.name, artistName));
}

export async function loadVerifiedRelease(id: string, title?: string | null, artistName?: string | null): Promise<AlbumDetails | null> {
  const album = await api.getAlbum(id).catch(() => null);
  const verified = album && isVerifiedRelease(album, id, title, artistName) ? album : null;
  if (verified?.tracks.some(track => !track.catalogUnavailable)) return verified;
  if (!title || !artistName) return verified;
  if (album && !verified && (album.id !== id || key(album.title) !== "zoo")) return null;
  const release = album
    ? { ...album, title }
    : { type: "album" as const, id, title, artists: [{ id: "", name: artistName }] };
  const track = getKnownSingleTrack(release);
  return track ? { ...release, tracks: [track], trackCount: 1 } : verified;
}
