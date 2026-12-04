import type { AlbumDetails, Track } from "@/shared/contracts";
import { sameArtistName } from "@/shared/media/artistIdentity";

export function getKnownSingleTrack(release: Pick<AlbumDetails, "id" | "title" | "artists" | "cover">): Track | undefined {
  const title = release.title.trim().replace(/[\u201c\u201d]/g, '"');
  if (!/^Zoo \(From "Zoo(?:topia|tropolis) 2"\)$/i.test(title) ||
      !release.artists.some(credit => sameArtistName(credit.name, "Shakira"))) return;

  // Walt Disney Records' original release, separate from the Japanese single and the video.
  return {
    id: "WTRm-Yr5Foo",
    title: release.title,
    artists: release.artists,
    durationMs: 191_000,
    album: { id: release.id, title: release.title },
    cover: release.cover,
    musicVideoType: "MUSIC_VIDEO_TYPE_ATV",
  };
}
