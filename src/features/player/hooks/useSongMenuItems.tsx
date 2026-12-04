import { ShareForwardLine } from "@mingcute/react";
import { LuClock, LuDownload, LuEyeOff, LuFolderPlus, LuHeart, LuListPlus, LuPlus, LuRadio, LuStepForward, LuTrash2, LuUserMinus } from "react-icons/lu";
import { resolveApiErrorMessage } from "@/shared/api/api";
import { shareEntity } from "@/shared/utils/share";
import { resolveArtistAvatar } from "@/features/artist/hooks/artistAvatar";
import { useIsTrackLiked, useLikeTrack, useUnlikeTrack, useModalStore } from "@/features/library";
import { useTranslation } from "@/languages";
import { showToast } from "@/shared/ui";
import type { DropdownMenuItem } from "@/shared/ui/DropdownMenu";
import type { Track as ApiTrack } from "@/shared/contracts";
import { playerEngine } from "../engine/playerEngine";
import { recommendationArtistKey, useRecommendationPreferences } from "../store/recommendationPreferences";

export interface SongMenuContext {
  id?: string;
  title: string;
  artists: string;
  artistId?: string;
  artistName?: string;
  coverUrl: string;
  duration?: string;
  durationMs?: number;
  albumTitle?: string;
  searchType?: "track" | "album" | "artist" | "playlist";
  totalTracks?: number;
  playlistId?: string;
  playlistItemId?: string;
  playlistTitle?: string;
  addedDateLabel?: string;
  trackSnapshot?: ApiTrack;
  downloadUnavailable?: boolean;
}

export function useSongMenuItems({
  id, title, artists, artistId, artistName, coverUrl, duration, durationMs = 0, albumTitle,
  searchType = "track", totalTracks, playlistId, playlistItemId, playlistTitle, addedDateLabel, trackSnapshot, downloadUnavailable,
}: SongMenuContext): DropdownMenuItem[] {
  const { t } = useTranslation();
  const liked = useIsTrackLiked(id);
  const like = useLikeTrack();
  const unlike = useUnlikeTrack();
  const primaryArtist = artistName?.trim() || artists.split(",")[0]?.trim();
  const artistKey = primaryArtist ? recommendationArtistKey(primaryArtist) : undefined;
  const trackKey = `id:${id}`;
  const trackHidden = useRecommendationPreferences(state => Object.hasOwn(state.tracks, trackKey));
  const artistHidden = useRecommendationPreferences(state => Boolean(artistKey && Object.hasOwn(state.artists, artistKey)));
  if (!id) return [];

  const track = { id, title, artists, artistId, coverUrl, durationMs, playCount: 0 };
  const items: DropdownMenuItem[] = searchType === "track" ? [
    { id: "start-radio", label: t("common.start_radio"), icon: <LuRadio size={15} />, onClick: () => playerEngine.startRadioStation(track) },
    { id: "play-next", label: t("common.play_next"), icon: <LuStepForward size={15} />, onClick: () => { playerEngine.playNext(track); } },
    {
      id: "add-to-queue", label: t("common.add_to_queue"), icon: <LuListPlus size={15} />,
      onClick: () => {
        playerEngine.addToQueue(track);
        showToast(t("common.added_to_queue"), "checkmark", { description: artists ? `${title} — ${artists}` : title });
      },
    },
    {
      id: liked ? "unlike-track" : "like-track", label: t(liked ? "common.unlike" : "common.like"),
      separatorBefore: true,
      icon: <LuHeart size={15} className={liked ? "fill-red-500 text-red-500" : undefined} />,
      onClick: () => liked ? unlike.mutate(id) : like.mutate({ trackId: id, track }),
    },
    {
      id: "add-to-playlist", label: t("common.add_to_playlist"), icon: <LuPlus size={15} />,
      onClick: () => useModalStore.getState().openAddToPlaylist({
        id, title, artists, coverUrl, duration,
        trackSnapshot: trackSnapshot ?? {
          id, title, artists: [{ id: artistId ?? "", name: primaryArtist || artists }], durationMs,
          ...(coverUrl ? { cover: { url: coverUrl, width: 480, height: 480 } } : {}),
          ...(albumTitle ? { album: { id: "", title: albumTitle } } : {}),
        },
      }),
    },
  ] : [{
    id: "add-to-library", label: t("common.add_to_library"), icon: <LuFolderPlus size={15} />,
    onClick: () => useModalStore.getState().openAddToLibrary({ id, title, coverUrl, type: searchType, subtitle: artists, totalTracks }),
  }];

  // Local files and personal mixes cannot be opened on another device.
  const canShare = !/^(local:|daily-mix|mix-|yt-account:)/.test(id);
  if (canShare) items.push({
    id: "share", label: t("common.share"), icon: <ShareForwardLine size={15} />,
    separatorBefore: searchType === "track",
    onClick: async () => {
      try {
        const artistAvatarUrl = searchType === "track" ? await resolveArtistAvatar(artistId, primaryArtist) ?? undefined : undefined;
        const result = await shareEntity(searchType, id, { title, subtitle: artists, coverUrl, artistAvatarUrl });
        if (result === "copied") showToast(t("sharing.copied"), "checkmark");
      } catch (error) {
        showToast(resolveApiErrorMessage(error, t, "sharing.failed"), "error");
      }
    },
  });
  if (searchType === "track" && !id.startsWith("local:")) {
    if (!downloadUnavailable && !trackSnapshot?.catalogUnavailable) items.push({
      id: "download-track",
      label: t("common.download"),
      icon: <LuDownload size={15} />,
      separatorBefore: !canShare,
      onClick: () => useModalStore.getState().openDownloadTrack({
        ...track,
        artistList: trackSnapshot?.artists,
        album: trackSnapshot?.album,
        explicit: trackSnapshot?.explicit,
      }),
    });
    items.push({
      id: "recommendation-track", label: t(trackHidden ? "common.recommend_track_again" : "common.dont_recommend_track"),
      separatorBefore: true,
      icon: <LuEyeOff size={15} />,
      onClick: () => useRecommendationPreferences.getState().toggle("tracks", trackKey),
    });
    if (artistKey) items.push({
      id: "recommendation-artist", label: t(artistHidden ? "common.recommend_artist_again" : "common.dont_recommend_artist"),
      icon: <LuUserMinus size={15} />,
      onClick: () => useRecommendationPreferences.getState().toggle("artists", artistKey),
    });
  }
  if (searchType === "track" && playlistId) items.push({
    id: "remove-from-playlist", label: t("common.remove_from_playlist"), icon: <LuTrash2 size={15} />, danger: true, separatorBefore: true,
    onClick: () => useModalStore.getState().openRemoveFromPlaylist({
      trackId: id, playlistItemId, trackTitle: title, trackArtists: artists, trackCoverUrl: coverUrl, playlistId, playlistTitle,
    }),
  });
  if (addedDateLabel) items.push({
    id: "date-added", label: addedDateLabel, icon: <LuClock size={15} />,
    separatorBefore: true, disabled: true, info: true, onClick: () => undefined,
  });
  return items;
}
