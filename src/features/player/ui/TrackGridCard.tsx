import TrackMenuHeader from "./TrackMenuHeader";
import { cleanTrackTitle } from "@/shared/utils/trackTitle";
import { memo, useCallback, useRef, useState } from "react";
import { PlayFill, More2Fill, MusicLine, HeartFill, HeartLine, CheckLine } from "@mingcute/react";
import CoverImage from "@/features/covers/ui/CoverImage";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import ExplicitBadge from "@/shared/ui/ExplicitBadge";
import { ArtistLink } from "@/features/artist";
import type { Track } from "@/shared/types";
import { useSongMenuItems } from "../hooks/useSongMenuItems";
import { useIsTrackLiked, useLikeTrack, useUnlikeTrack } from "@/features/library/hooks";
import { useTranslation } from "@/languages";
import { useLongPress } from "@/shared/hooks/useLongPress";

export interface TrackGridCardProps {
  track: Track;
  rowNumber?: number;
  coverFallback?: string;
  isCurrent?: boolean;
  playlistId?: string;
  playlistTitle?: string;
  onPlay: (track: Track) => void;
  showLikeButton?: boolean;
  variant?: "grid" | "shelf";
  virtualized?: boolean;
  selection?: { checked: boolean; onChange: (checked: boolean) => void };
}

/** a track as a tile: cover, title, artist; same menu as the list rows */
function TrackGridCard({ track, rowNumber, coverFallback, isCurrent, playlistId, playlistTitle, onPlay, showLikeButton = false, variant = "grid", virtualized = false, selection }: TrackGridCardProps) {
  const { t } = useTranslation();
  const coverUrl = track.coverUrl || coverFallback || "";
  const displayTitle = cleanTrackTitle(track.title, track.artists)?.trim() || t("player.track_unavailable_title");
  const menuItems = useSongMenuItems({
    id: track.id,
    title: track.title,
    artists: track.artists,
    artistId: track.artistId,
    artistName: track.artistList?.find((artist) => artist.name)?.name ?? track.artists.split(",")[0]?.trim(),
    coverUrl,
    albumTitle: track.album?.title,
    trackSnapshot: {
      id: track.id,
      title: track.title,
      artists: track.artistList?.map(({ id, name }) => ({ id: id ?? "", name }))
        ?? [{ id: track.artistId ?? "", name: track.artists || "" }],
      durationMs: track.durationMs,
      ...(coverUrl ? { cover: { url: coverUrl, width: 480, height: 480 } } : {}),
      ...(track.album ? { album: track.album } : {}),
      ...(track.explicit !== undefined ? { explicit: track.explicit } : {}),
    },
    durationMs: track.durationMs,
    searchType: "track",
    downloadUnavailable: Boolean(track.onlyOnDevice || track.catalogUnavailable),
    playlistId,
    playlistItemId: track.playlistItemId,
    playlistTitle,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const isLiked = useIsTrackLiked(track.id);
  const likeMutation = useLikeTrack();
  const unlikeMutation = useUnlikeTrack();
  const togglingLikeRef = useRef(false);

  const handleLikeToggle = useCallback(() => {
    if (togglingLikeRef.current) return;
    togglingLikeRef.current = true;
    const onSettled = () => {
      togglingLikeRef.current = false;
    };
    if (isLiked) {
      unlikeMutation.mutate(track.id, { onSettled });
    } else {
      likeMutation.mutate({ trackId: track.id, track }, { onSettled });
    }
  }, [isLiked, likeMutation, unlikeMutation, track]);

  const openMenuAt = (point: { x: number; y: number }) => {
    setMenuPosition(point);
    setMenuOpen(true);
  };
  const hasMenu = !selection && menuItems.length > 0;
  const { style: touchStyle, onTouchStart, ...longPress } = useLongPress(openMenuAt, hasMenu);

  return (
    <div
      className={`group/track-card relative flex min-w-0 flex-col gap-[8px] cursor-pointer select-none ${track.onlyOnDevice ? "opacity-[0.42]" : ""}`}
      style={{
        ...touchStyle,
        contentVisibility: virtualized ? undefined : "auto",
        containIntrinsicSize: virtualized ? undefined : "auto 220px",
        fontFamily: "var(--font-inter), sans-serif",
      }}
      {...longPress}
      onTouchStart={event => {
        if (!(event.target as HTMLElement).closest("a, button")) onTouchStart(event);
      }}
      onClick={selection ? undefined : () => onPlay(track)}
      onContextMenu={event => {
        if (event.defaultPrevented || !hasMenu) return;
        event.preventDefault();
        event.stopPropagation();
        openMenuAt({ x: event.clientX, y: event.clientY });
      }}
    >
      <div className={`relative aspect-square w-full overflow-hidden ${variant === "shelf" ? "rounded-md bg-border-alpha-14" : "rounded-[16px] bg-bg-elevated"}`}>
        {coverUrl ? (
          <CoverImage
            src={coverUrl}
            alt={track.title}
            fill
            sizes="200px"
            className="object-cover transition-all duration-300 group-hover/track-card:brightness-[0.8]"
            draggable={false}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-text-tertiary">
            <MusicLine size={32} />
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-[8px] top-[8px] flex items-center justify-between gap-[6px]">
          <div className="flex min-w-0 items-center gap-[6px]">
            {rowNumber !== undefined && (
              <span className="lane-frost-control lane-frost-control--cover min-w-0 truncate rounded-lg px-2 text-center text-[12px] leading-[28px] tabular-nums text-white">
                {rowNumber}
              </span>
            )}
            {showLikeButton && !selection && (
              <button
                type="button"
                aria-label={isLiked ? t("common.unlike") : t("common.like")}
                aria-pressed={isLiked}
                onClick={(event) => {
                  event.stopPropagation();
                  handleLikeToggle();
                }}
                className={`lane-frost-control lane-frost-control--cover inline-flex size-[28px] shrink-0 items-center justify-center rounded-full border-0 p-0 transition-[opacity,background-color] group-hover/track-card:pointer-events-auto group-hover/track-card:opacity-100 focus-visible:opacity-100 cursor-pointer ${
                  isLiked ? "pointer-events-auto text-[#ff3b5c] opacity-100" : "text-white opacity-0"
                }`}
              >
                {isLiked ? <HeartFill size={16} /> : <HeartLine size={16} />}
              </button>
            )}
          </div>
          {hasMenu && (
            <button
              type="button"
              aria-label={t("common.more_options")}
              aria-expanded={menuOpen}
              onClick={(event) => {
                event.stopPropagation();
                const { left, bottom } = event.currentTarget.getBoundingClientRect();
                openMenuAt({ x: left, y: bottom + 4 });
              }}
              className="lane-frost-control lane-frost-control--cover inline-flex size-[28px] shrink-0 items-center justify-center rounded-full border-0 p-0 text-white opacity-0 transition-[opacity,background-color] group-hover/track-card:pointer-events-auto group-hover/track-card:opacity-100 focus-visible:opacity-100 aria-expanded:pointer-events-auto aria-expanded:opacity-100 [@media(hover:none)]:hidden cursor-pointer"
            >
              <More2Fill size={18} />
            </button>
          )}
        </div>
        {selection ? (
          <span
            aria-hidden="true"
            className={`absolute bottom-2 right-2 grid size-7 place-items-center rounded-lg border border-white ${
              selection.checked ? "bg-white text-black" : "bg-black/60"
            }`}
          >
            {selection.checked && <CheckLine size={18} />}
          </span>
        ) : (
          <span
            className={`absolute bottom-[8px] right-[8px] inline-flex h-[38px] w-[38px] items-center justify-center rounded-full bg-white text-black shadow-[0_6px_18px_rgba(0,0,0,0.35)] transition-all duration-200 ${
              isCurrent ? "opacity-100 translate-y-0" : "opacity-0 translate-y-[6px] group-hover/track-card:opacity-100 group-hover/track-card:translate-y-0"
            }`}
          >
            <PlayFill size={18} className="translate-x-[1px]" />
          </span>
        )}
      </div>
      <div className="min-w-0">
        <p className={`m-0 truncate text-[14px] font-[500] ${isCurrent ? "text-accent-primary" : "text-text-primary"}`}>{displayTitle}</p>
        <p className="m-0 mt-[2px] flex min-w-0 items-center gap-[5px] text-[13px] text-text-tertiary" onClick={(e) => e.stopPropagation()}>
          {track.explicit && <ExplicitBadge size="md" className="shrink-0" />}
          {selection ? (
            <span className="truncate">{track.artists}</span>
          ) : (
            <ArtistLink name={track.artists} artistId={track.artistId} artistList={track.artistList} trackId={track.id} className="text-text-tertiary" />
          )}
        </p>
      </div>
      {selection && (
        <button
          type="button"
          aria-label={displayTitle}
          aria-pressed={selection.checked}
          disabled={Boolean(track.onlyOnDevice || track.catalogUnavailable)}
          onClick={() => selection.onChange(!selection.checked)}
          className="absolute inset-0 w-full cursor-pointer rounded-[16px] border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-text-primary disabled:cursor-not-allowed"
        />
      )}
      {hasMenu && (
        <DropdownMenu
          trigger={<span />}
          items={menuItems}
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            if (!open) setMenuPosition(null);
          }}
          position={menuPosition}
          closeLabel={t("common.close")}
          mobileSheetHeader={<TrackMenuHeader coverUrl={coverUrl} title={displayTitle} artists={track.artists} />}
        />
      )}
    </div>
  );
}

export default memo(TrackGridCard);
