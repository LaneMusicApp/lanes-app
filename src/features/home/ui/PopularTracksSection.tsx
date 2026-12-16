import { memo, useState, useRef, useCallback, useEffect } from "react";
import { More2Fill } from "@mingcute/react";
import { HomeHeadingText } from "./HomeHeading";
import { useNavigate } from "react-router-dom";
import ScrollableRow from "@/shared/ui/ScrollableRow";
import { playerEngine } from "@/features/player";
import { useSongMenuItems } from "@/features/player/hooks/useSongMenuItems";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { useToast } from "@/shared/ui";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import type { PopularItem } from "../hooks/usePopularTracks";
import type { Track } from "@/shared/types";
import ArtistLink from "@/features/artist/ui/ArtistLink";
import CoverImage from "@/features/covers/ui/CoverImage";
import ExplicitBadge from "@/shared/ui/ExplicitBadge";
import { useTranslation } from "@/languages";
import { useLongPress } from "@/shared/hooks/useLongPress";
import TrackMenuHeader from "@/features/player/ui/TrackMenuHeader";
import { loadVerifiedRelease } from "@/features/collection/hooks/loadVerifiedRelease";
import { toClientTrack } from "@/shared/api";
import { showToast } from "@/shared/ui/Toast";
import { shouldTryReleasePlayback } from "../hooks/weeklyReleases";
import type { PopularAlbumItem } from "../hooks/usePopularTracks";

export interface PopularTracksSectionProps {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  items: PopularItem[];
  showRanks?: boolean;
  showTrackStats?: boolean;
  headingMarginTop?: string;
  rowClassName?: string;
  emptyMessage?: string;
  loading?: boolean;
  playSingles?: boolean;
}

function TrackCard({
  item,
  index,
  showRanks,
  showTrackStats,
}: {
  item: PopularItem & { type: "track" };
  index: number;
  showRanks?: boolean;
  showTrackStats?: boolean;
}) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { t, locale } = useTranslation();
  const listenedMs = item.playedDurationMs;
  const seconds = typeof listenedMs === "number" && Number.isFinite(listenedMs) && listenedMs >= 0
    ? Math.floor(listenedMs / 1000)
    : undefined;
  const hours = seconds === undefined ? 0 : Math.floor(seconds / 3600);
  const listenedTime = seconds === undefined ? undefined : [
    ...(hours ? [hours.toLocaleString(locale)] : []),
    String(Math.floor(seconds / 60) % 60).padStart(hours ? 2 : 1, "0"),
    String(seconds % 60).padStart(2, "0"),
  ].join(":");
  const { toast } = useToast();
  const trackDoubleClickBehavior = usePlayerStore(
    (state) => state.trackDoubleClickBehavior,
  );

  const menuItems = useSongMenuItems({
    id: item.item.id,
    title: item.item.title,
    artists: item.item.artists,
    coverUrl: item.item.coverUrl,
    durationMs: item.item.durationMs,
    searchType: "track",
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const openMenuAt = (point: { x: number; y: number }) => {
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    clickTimerRef.current = null;
    setMenuPosition(point);
    setMenuOpen(true);
  };
  const { onTouchStart, ...longPress } = useLongPress(openMenuAt, menuItems.length > 0);
  useEffect(() => () => {
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
  }, []);

  const handleMenuOpenChange = useCallback((isOpen: boolean) => {
    setMenuOpen(isOpen);
    if (!isOpen) setMenuPosition(null);
  }, []);

  const handlePlay = useCallback(() => {
    void playerEngine.playTrack(
      item.item,
      [item.item],
      `${item.item.title} Radio`,
      item.item.coverUrl,
    );
  }, [item.item]);

  const handleDoubleClick = useCallback(() => {
    if (trackDoubleClickBehavior === "queue") {
      playerEngine.addToQueue({
        id: item.item.id,
        title: item.item.title,
        artists: item.item.artists,
        coverUrl: item.item.coverUrl,
        durationMs: item.item.durationMs,
        playCount: item.item.playCount ?? 0,
      });
      toast(t("common.added_to_queue"), "checkmark", {
        description: item.item.artists
          ? `${item.item.title} — ${item.item.artists}`
          : item.item.title,
      });
    } else {
      handlePlay();
    }
  }, [trackDoubleClickBehavior, item.item, handlePlay, toast, t]);

  const handleClick = (e: React.MouseEvent) => {
    const detail = (e as React.MouseEvent<HTMLDivElement>).detail;
    if (detail >= 2) {
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      handleDoubleClick();
      return;
    }

    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      handlePlay();
    }, 200);
  };

  return (
    <div
      className="group flex-shrink-0 w-[175px] cursor-pointer select-none"
      {...longPress}
      onTouchStart={event => {
        if (!(event.target as HTMLElement).closest("a, button")) onTouchStart(event);
      }}
      onClick={handleClick}
      onContextMenu={event => {
        if (event.defaultPrevented || !menuItems.length) return;
        event.preventDefault();
        event.stopPropagation();
        openMenuAt({ x: event.clientX, y: event.clientY });
      }}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-md bg-border-alpha-14">
        {showRanks && (
          <div
            className={`absolute top-2 left-2 z-10 flex items-center justify-center min-w-[22px] h-[20px] px-1 rounded-[3px] text-[10px] font-bold tracking-tight ${
              index === 0
                ? "bg-amber-400 text-black"
                : index === 1
                  ? "bg-slate-200 text-black"
                  : index === 2
                    ? "bg-amber-700 text-white"
                     : "lane-frost-control lane-frost-control--cover text-white"
            }`}
          >
            #{index + 1}
          </div>
        )}

        {item.item.coverUrl && (
          <CoverImage
            src={item.item.coverUrl}
            alt={item.item.title}
            fill
            sizes="175px"
            className={`object-cover transition-all duration-300 group-hover:brightness-[1.15] ${
              imageLoaded ? "opacity-100" : "opacity-0"
            }`}
            onLoad={() => setImageLoaded(true)}
          />
        )}
        {menuItems.length > 0 && (
          <button type="button" aria-label={t("common.more_options")} aria-expanded={menuOpen}
            data-tooltip={t("common.more_options")}
            className="lane-frost-control lane-frost-control--cover pointer-events-none absolute right-[8px] top-[8px] grid size-[28px] place-items-center rounded-full border-0 p-0 text-white opacity-0 transition-[opacity,background-color] group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:pointer-events-auto aria-expanded:opacity-100 [@media(hover:none)]:hidden cursor-pointer"
            onClick={event => {
              event.stopPropagation();
              const { left, bottom } = event.currentTarget.getBoundingClientRect();
              openMenuAt({ x: left, y: bottom + 4 });
            }}>
            <More2Fill size={18} />
          </button>
        )}
      </div>

      <div className="flex flex-col mt-[8px]">
        <span className="truncate text-[14px] font-[500] text-text-primary">
          {item.item.title}
        </span>
        <div className="flex min-w-0 items-center overflow-hidden text-[13px] text-text-tertiary">
          {item.item.explicit && <ExplicitBadge size="md" className="mr-[6px] shrink-0" />}
          <ArtistLink
            name={item.item.artists}
            artistId={item.item.artistId}
            artistList={item.item.artistList}
            className="text-[13px] text-text-tertiary"
          />
        </div>
        {showTrackStats && (
          <span className="mt-0.5 truncate text-[12px] text-text-tertiary tabular-nums">
            {t(item.playCount === 1 ? "home.chartPlay" : "home.chartPlays", {
              plays: item.playCount.toLocaleString(locale),
            })}
            {listenedTime !== undefined && ` · ${listenedTime}`}
          </span>
        )}
      </div>

      {menuItems.length > 0 && (
        <DropdownMenu
          trigger={<span />}
          items={menuItems}
          open={menuOpen}
          onOpenChange={handleMenuOpenChange}
          position={menuPosition}
          closeLabel={t("common.close")}
          mobileSheetHeader={<TrackMenuHeader coverUrl={item.item.coverUrl} title={item.item.title} artists={item.item.artists} />}
        />
      )}
    </div>
  );
}

function AlbumCard({
  item,
  index,
  showRanks,
  onOpenRelease,
  busy = false,
}: {
  item: PopularItem & { type: "album" };
  index: number;
  showRanks?: boolean;
  onOpenRelease?: (album: PopularAlbumItem) => void;
  busy?: boolean;
}) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const navigate = useNavigate();
  const { locale } = useTranslation();

  const menuItems = useSongMenuItems({
    id: item.item.id,
    title: item.item.title,
    artists: item.item.artist,
    coverUrl: item.item.coverUrl,
    searchType: "album",
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (menuItems.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      setMenuPosition({ x: e.clientX, y: e.clientY });
      setMenuOpen(true);
    },
    [menuItems],
  );

  const handleMenuOpenChange = useCallback((isOpen: boolean) => {
    setMenuOpen(isOpen);
    if (!isOpen) setMenuPosition(null);
  }, []);

  const handleClick = () => {
    if (busy) return;
    if (onOpenRelease) {
      onOpenRelease(item.item);
      return;
    }
    navigate(
      `/collection?type=album&id=${encodeURIComponent(item.item.id)}`,
    );
  };

  return (
    <div
      className="group flex-shrink-0 w-[175px] cursor-pointer select-none"
      role="button"
      tabIndex={0}
      aria-busy={busy}
      onClick={handleClick}
      onKeyDown={event => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          handleClick();
        }
      }}
      onContextMenu={handleContextMenu}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-md bg-border-alpha-14">
        {showRanks && (
          <div className="lane-frost-control lane-frost-control--cover absolute top-2 left-2 z-10 flex items-center justify-center min-w-[22px] h-[20px] px-1 rounded-[3px] text-[10px] font-bold tracking-tight text-white">
            #{index + 1}
          </div>
        )}
        {item.item.coverUrl && (
          <CoverImage
            src={item.item.coverUrl}
            alt={item.item.title}
            fill
            sizes="175px"
            className={`object-cover transition-all duration-300 group-hover:brightness-[1.15] ${
              imageLoaded ? "opacity-100" : "opacity-0"
            }`}
            onLoad={() => setImageLoaded(true)}
          />
        )}
      </div>
      <div className="flex flex-col mt-[8px]">
        <span className="truncate text-[14px] font-[500] text-text-primary">
          {item.item.title}
        </span>
        <div className="flex min-w-0 items-center overflow-hidden text-[13px] text-text-tertiary">
          {item.item.explicit && <ExplicitBadge size="md" className="mr-[6px] shrink-0" />}
          <span className="truncate text-[13px] text-text-tertiary">
            {item.item.artist}
          </span>
        </div>
        {item.item.releaseDate && (
          <time dateTime={item.item.releaseDate} className="mt-0.5 text-[12px] text-text-tertiary">
            {new Date(item.item.releaseDate).toLocaleDateString(locale, {
              day: "numeric", month: "short", timeZone: "UTC",
            })}
          </time>
        )}
      </div>

      {menuItems.length > 0 && (
        <DropdownMenu
          trigger={<span />}
          items={menuItems}
          open={menuOpen}
          onOpenChange={handleMenuOpenChange}
          position={menuPosition}
        />
      )}
    </div>
  );
}

function PlaylistCard({
  item,
  index,
  showRanks,
}: {
  item: PopularItem & { type: "playlist" };
  index: number;
  showRanks?: boolean;
}) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const navigate = useNavigate();

  const menuItems = useSongMenuItems({
    id: item.item.id,
    title: item.item.title,
    artists: item.item.owner,
    coverUrl: item.item.coverUrl,
    searchType: "playlist",
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (menuItems.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      setMenuPosition({ x: e.clientX, y: e.clientY });
      setMenuOpen(true);
    },
    [menuItems],
  );

  const handleMenuOpenChange = useCallback((isOpen: boolean) => {
    setMenuOpen(isOpen);
    if (!isOpen) setMenuPosition(null);
  }, []);

  const handleClick = () => {
    navigate(
      `/collection?type=playlist&id=${encodeURIComponent(item.item.id)}`,
    );
  };

  return (
    <div
      className="group flex-shrink-0 w-[175px] cursor-pointer select-none"
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-md bg-border-alpha-14">
        {showRanks && (
          <div className="absolute top-2 left-2 z-10 flex items-center justify-center min-w-[22px] h-[20px] px-1 rounded-[3px] text-[10px] font-bold tracking-tight bg-bg-panel text-text-secondary">
            #{index + 1}
          </div>
        )}
        {item.item.coverUrl && (
          <CoverImage
            src={item.item.coverUrl}
            alt={item.item.title}
            fill
            sizes="175px"
            className={`object-cover transition-all duration-300 group-hover:brightness-[1.15] ${
              imageLoaded ? "opacity-100" : "opacity-0"
            }`}
            onLoad={() => setImageLoaded(true)}
          />
        )}
      </div>
      <div className="flex flex-col mt-[8px]">
        <span className="truncate text-[14px] font-[500] text-text-primary">
          {item.item.title}
        </span>
        <span className="truncate text-[13px] text-text-tertiary">
          {item.item.owner}
        </span>
      </div>

      {menuItems.length > 0 && (
        <DropdownMenu
          trigger={<span />}
          items={menuItems}
          open={menuOpen}
          onOpenChange={handleMenuOpenChange}
          position={menuPosition}
        />
      )}
    </div>
  );
}

function ArtistCard({ item }: { item: PopularItem & { type: "artist" } }) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const { t } = useTranslation();
  const navigate = useNavigate();

  const menuItems = useSongMenuItems({
    id: item.item.id,
    title: item.item.name,
    artists: "",
    coverUrl: item.item.imageUrl || "",
    searchType: "artist",
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (menuItems.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      setMenuPosition({ x: e.clientX, y: e.clientY });
      setMenuOpen(true);
    },
    [menuItems],
  );

  const handleMenuOpenChange = useCallback((isOpen: boolean) => {
    setMenuOpen(isOpen);
    if (!isOpen) setMenuPosition(null);
  }, []);

  const handleClick = () => {
    navigate(`/artist?id=${encodeURIComponent(item.item.id)}`);
  };

  return (
    <div
      className="group flex-shrink-0 w-[175px] cursor-pointer select-none"
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-full bg-border-alpha-14">
        {item.item.imageUrl && (
          <CoverImage
            src={item.item.imageUrl}
            alt={item.item.name}
            fill
            sizes="175px"
            className={`object-cover transition-all duration-300 group-hover:brightness-[1.15] ${
              imageLoaded ? "opacity-100" : "opacity-0"
            }`}
            onLoad={() => setImageLoaded(true)}
          />
        )}
      </div>
      <div className="flex flex-col mt-[8px] items-center text-center">
        <span className="truncate w-full text-[14px] font-[500] text-text-primary">
          {item.item.name}
        </span>
        <span className="truncate w-full text-[13px] text-text-tertiary">
          {t("artist.listeners", { count: item.item.followers })}
        </span>
      </div>

      {menuItems.length > 0 && (
        <DropdownMenu
          trigger={<span />}
          items={menuItems}
          open={menuOpen}
          onOpenChange={handleMenuOpenChange}
          position={menuPosition}
        />
      )}
    </div>
  );
}

const PopularItemCard = memo(function PopularItemCard({
  item,
  index,
  showRanks,
  showTrackStats,
  onOpenRelease,
  busy,
}: {
  item: PopularItem;
  index: number;
  showRanks?: boolean;
  showTrackStats?: boolean;
  onOpenRelease?: (album: PopularAlbumItem) => void;
  busy?: boolean;
}) {
  switch (item.type) {
    case "track":
      return (
        <TrackCard
          item={item}
          index={index}
          showRanks={showRanks}
          showTrackStats={showTrackStats}
        />
      );
    case "album":
      return <AlbumCard item={item} index={index} showRanks={showRanks} onOpenRelease={onOpenRelease} busy={busy} />;
    case "playlist":
      return <PlaylistCard item={item} index={index} showRanks={showRanks} />;
    case "artist":
      return <ArtistCard item={item} />;
  }
});

function PopularTracksSection({
  title,
  subtitle,
  icon,
  badge,
  items,
  showRanks = false,
  showTrackStats = false,
  headingMarginTop = "mt-[22px]",
  rowClassName = "",
  emptyMessage,
  loading = false,
  playSingles = false,
}: PopularTracksSectionProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const activation = useRef(0);
  const [busyRelease, setBusyRelease] = useState<string>();
  useEffect(() => () => { activation.current++; }, []);
  const openNewRelease = useCallback(async (album: PopularAlbumItem) => {
    const revision = ++activation.current;
    const openCollection = () => navigate(`/collection?type=album&id=${encodeURIComponent(album.id)}`);
    if (!shouldTryReleasePlayback(album)) {
      setBusyRelease(undefined);
      openCollection();
      return;
    }

    setBusyRelease(album.id);
    try {
      const release = await loadVerifiedRelease(album.id, album.title, album.artist);
      if (revision !== activation.current) return;
      if (!release && !album.totalTracks && album.albumType.toLowerCase() !== "single") {
        openCollection();
        return;
      }
      if (release && Math.max(release.trackCount ?? 0, release.tracks.length) > 1) {
        openCollection();
        return;
      }
      const recording = release?.tracks[0];
      if (!recording || recording.catalogUnavailable) {
        showToast(t("player.track_unavailable_title"), "error", { description: album.title });
        return;
      }
      const track = toClientTrack(recording);
      await playerEngine.playTrack(track, [track], `album:${album.id}`, album.coverUrl);
    } catch {
      if (revision === activation.current) showToast(t("player.track_unavailable_title"), "error", { description: album.title });
    } finally {
      if (revision === activation.current) setBusyRelease(undefined);
    }
  }, [navigate, t]);
  return (
    <div className="home-scroll-section flex flex-col">
      <div className={`${headingMarginTop} px-8 flex items-center justify-between`}>
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2.5">
            {icon && <div className="flex items-center shrink-0">{icon}</div>}
            <h2
              className="text-text-primary text-[21px] font-semibold m-0 leading-tight tracking-tight"
              style={{ fontFamily: "var(--font-inter), sans-serif" }}
            >
              <HomeHeadingText title={title} />
            </h2>
            {badge}
          </div>
          {subtitle && (
            <p className="text-[13px] text-text-tertiary m-0 mt-0.5 font-normal">
              {subtitle}
            </p>
          )}
        </div>
      </div>

      {items.length > 0 ? (
        <ScrollableRow
          className={`flex gap-[28px] pl-8 pr-8 mt-[12px] overflow-x-auto pb-[2px] ${rowClassName}`}
        >
          {items.map((item, index) => (
            <PopularItemCard
              key={`${item.type}-${item.item.id}-${index}`}
              item={item}
              index={index}
              showRanks={showRanks}
              showTrackStats={showTrackStats}
              onOpenRelease={playSingles ? openNewRelease : undefined}
              busy={item.type === "album" && item.item.id === busyRelease}
            />
          ))}
        </ScrollableRow>
      ) : loading ? (
        <div aria-busy="true" className={`mt-3 flex gap-7 overflow-hidden px-8 pb-0.5 ${rowClassName}`}>
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="w-[175px] shrink-0" aria-hidden="true">
              <div className="skeleton-shimmer aspect-square rounded-md" />
              <div className="skeleton-shimmer mt-2 h-3.5 w-3/4 rounded" />
              <div className="skeleton-shimmer mt-1.5 h-3 w-1/2 rounded" />
            </div>
          ))}
        </div>
      ) : emptyMessage && (
        <p className="m-0 mt-2 px-8 text-[13px] text-text-tertiary">{emptyMessage}</p>
      )}
    </div>
  );
}

export default memo(PopularTracksSection);
