import { ArtistSelectButton, ArtistSelectionToolbar, useArtistTrackSelection, canSelectArtistTrack } from "./ArtistTrackSelection";
import { useMemo } from "react";
import { playerEngine } from "@/features/player/engine/playerEngine";
import TrackGridCard from "@/features/player/ui/TrackGridCard";
import { useTranslation } from "@/languages";
import type { Track } from "@/shared/types";
import { useYourArtistTracks } from "../hooks/useYourArtistTrackCount";
import { sameArtistName } from "@/shared/media/artistIdentity";
import ArtistReleaseShelf from "./ArtistReleaseShelf";

function withProfileCredit(track: Track, id: string, name: string): Track {
  const matches = (credit: { id?: string; name: string }) =>
    credit.id && credit.id !== "unknown" ? credit.id === id : sameArtistName(credit.name, name);
  if (track.artistList?.length) {
    if (!track.artistList.some(credit => matches(credit) && credit.name !== name)) return track;
    const artistList = track.artistList.map(credit => matches(credit) ? { ...credit, name } : credit);
    return { ...track, artistList, artists: artistList.map(credit => credit.name).join(", ") };
  }
  return track.artists !== name && sameArtistName(track.artists, name) && matches({ id: track.artistId, name: track.artists })
    ? { ...track, artists: name }
    : track;
}

export function ArtistSavedTracksShelf({ tracks, name, coverUrl }: {
  tracks: Track[];
  name: string;
  coverUrl?: string;
}) {
  const { t } = useTranslation();
  const selection = useArtistTrackSelection(tracks);
  if (!tracks.length) return null;

  return (
    <ArtistReleaseShelf
      label={t("artist.saved_tracks")}
      items={tracks}
      headingAction={<ArtistSelectButton selection={selection} />}
      beforeCards={<ArtistSelectionToolbar selection={selection} />}
      renderCard={(track) => (
        <TrackGridCard
          track={track}
          variant="shelf"
          selection={selection.selecting ? { checked: selection.selectedIds.has(track.id), onChange: checked => { if (canSelectArtistTrack(track)) selection.toggle(track.id, checked); } } : undefined}
          coverFallback={coverUrl}
          onPlay={() => playerEngine.playTrack(track, tracks, name, coverUrl, tracks.indexOf(track))}
        />
      )}
    />
  );
}

export default function ArtistSavedTracks({ id, name, coverUrl }: {
  id: string | null;
  name: string;
  coverUrl?: string;
}) {
  const { tracks } = useYourArtistTracks({ id, name });
  const withProfileName = useMemo(() => id && name ? tracks.map(track => withProfileCredit(track, id, name)) : tracks, [id, name, tracks]);
  return <ArtistSavedTracksShelf tracks={withProfileName} name={name} coverUrl={coverUrl} />;
}
