import { isArtistArtwork } from "@/shared/media/artistArtwork";
import type { ApiTrack, ArtistAlbum, ArtistRelease, Cover } from "@/shared/contracts";
import { asArray, asRecord, type JsonRecord, numberValue, trimmedString } from "@/shared/utils/json";
import { soundCloudPlaylistId, soundCloudTrackId, soundCloudUserId } from "./soundcloudIds";
import { sameArtistName } from "@/shared/media/artistIdentity";

const ARTWORK_SIZE = 500;
const ARTWORK_VARIANT = /-(?:large|t\d+x\d+|crop|original)(?=\.[a-z]+$)/i;

export interface SoundCloudArtistRef {
  id: string;
  name: string;
}

export function soundCloudCover(rawUrl: unknown): Cover | undefined {
  const url = trimmedString(rawUrl);
  if (!isArtistArtwork(url)) return undefined;
  return {
    url: url.replace(ARTWORK_VARIANT, `-t${ARTWORK_SIZE}x${ARTWORK_SIZE}`),
    width: ARTWORK_SIZE,
    height: ARTWORK_SIZE,
    fallbackUrl: url,
  };
}

export function mapSoundCloudArtist(rawUser: unknown): SoundCloudArtistRef | undefined {
  const user = asRecord(rawUser);
  const id = numberValue(user?.id);
  const username = trimmedString(user?.username);
  const fullName = trimmedString(user?.full_name);
  // Prefer the artist's own Cyrillic spelling when the other field is only
  // a transliteration. A different full name is not a replacement stage name.
  const name = fullName && username && /\p{Script=Cyrillic}/u.test(fullName) &&
    !/\p{Script=Cyrillic}/u.test(username) && sameArtistName(fullName, username)
    ? fullName : username ?? fullName;
  return id !== undefined && name ? { id: soundCloudUserId(id), name } : undefined;
}

export function alignSoundCloudArtistTracks(tracks: ApiTrack[], artist: SoundCloudArtistRef): ApiTrack[] {
  return tracks.map(track => track.artists.some(credit => credit.id === artist.id && credit.name !== artist.name)
    ? { ...track, artists: track.artists.map(credit => credit.id === artist.id ? artist : credit) }
    : track);
}

export function mapSoundCloudCatalogTrack(rawTrack: unknown): ApiTrack | null {
  const track = asRecord(rawTrack);
  const id = numberValue(track?.id);
  const title = trimmedString(track?.title);
  if (!track || id === undefined || !title) return null;
  const artist = mapSoundCloudArtist(track.user);
  const publisher = asRecord(track.publisher_metadata);
  const cover = soundCloudCover(track.artwork_url) ?? soundCloudCover(asRecord(track.user)?.avatar_url);
  const plays = numberValue(track.playback_count);
  const releaseDate = soundCloudReleaseDate(track);
  return {
    id: soundCloudTrackId(id),
    title,
    artists: artist ? [artist] : [],
    durationMs: numberValue(track.duration) ?? 0,
    ...(releaseDate ? { releaseDate } : {}),
    ...(plays !== undefined && plays >= 0 ? { plays } : {}),
    ...(cover ? { cover } : {}),
    ...(publisher?.explicit === true ? { explicit: true } : {}),
  };
}

export function mapSoundCloudTracks(rawTracks: unknown): ApiTrack[] {
  return asArray(rawTracks).flatMap((raw) => mapSoundCloudCatalogTrack(raw) ?? []);
}

export function soundCloudYear(record: JsonRecord): number | undefined {
  const date = trimmedString(record.release_date) ?? trimmedString(record.display_date) ?? trimmedString(record.created_at);
  const year = date ? Number.parseInt(date.slice(0, 4), 10) : Number.NaN;
  return Number.isFinite(year) && year > 1900 ? year : undefined;
}

export function soundCloudReleaseDate(record: JsonRecord): string | undefined {
  const date = trimmedString(record.release_date) ?? trimmedString(record.display_date) ?? trimmedString(record.created_at);
  return date?.match(/^\d{4}[-/]\d{2}[-/]\d{2}(?=$|[T ])/i)?.[0].replaceAll("/", "-");
}

export function soundCloudPlaylistCover(record: JsonRecord): Cover | undefined {
  const firstTrack = asRecord(asArray(record.tracks)[0]);
  return (
    soundCloudCover(record.artwork_url) ??
    soundCloudCover(firstTrack?.artwork_url) ??
    soundCloudCover(asRecord(record.user)?.avatar_url)
  );
}

export function mapSoundCloudRelease(rawPlaylist: unknown): ArtistAlbum | null {
  const record = asRecord(rawPlaylist);
  const id = numberValue(record?.id);
  const title = trimmedString(record?.title);
  if (!record || id === undefined || !title) return null;
  const cover = soundCloudPlaylistCover(record);
  const year = soundCloudYear(record);
  const releaseDate = soundCloudReleaseDate(record);
  const trackCount = numberValue(record.track_count);
  return {
    id: soundCloudPlaylistId(id),
    title,
    ...(year ? { year } : {}),
    ...(releaseDate ? { releaseDate } : {}),
    ...(cover ? { cover } : {}),
    ...(trackCount !== undefined ? { trackCount, totalTracks: trackCount } : {}),
  };
}

export function soundCloudReleaseType(rawPlaylist: unknown): ArtistRelease["releaseType"] | "album" {
  const setType = trimmedString(asRecord(rawPlaylist)?.set_type)?.toLowerCase();
  if (setType === "single") return "single";
  if (setType === "ep") return "ep";
  return "album";
}
