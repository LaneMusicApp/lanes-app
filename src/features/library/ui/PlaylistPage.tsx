import ShareButton from "@/shared/ui/ShareButton";
import { SwipeToQueue } from "@/shared/ui/SwipeToDelete";
import { useIsMobile } from "@/shared/hooks/useIsMobile";
import { useSearchParams } from "react-router-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo, Suspense } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import TrackListPageSkeleton from "@/shared/ui/TrackListPageSkeleton";
import { useToast, ReorderDropPlaceholder, FloatingDragCard, EntitySidebar, SIDEBAR_TITLE_CLASS, SIDEBAR_SUBTITLE_CLASS } from "@/shared/ui";
import {
  AddLine,
  PlayFill,
  HeartFill,
  PlaylistFill,
  PlaylistLine,
  CheckLine,
  PicLine,
  GridLine,
  MenuLine,
} from "@mingcute/react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  LuArrowDownAZ,
  LuArrowUpWideNarrow,
  LuCalendarDays,
  LuClock,
  LuDownload,
  LuExternalLink,
  LuListOrdered,
  LuLock,
  LuMusic,
  LuPencil,
  LuShuffle,
  LuText,
  LuTrash2,
  LuTrendingUp,
  LuX,
} from "react-icons/lu";
import type { IconType } from "react-icons";
import { useAuthStore } from "@/features/auth";
import { useOfflineLibraryStore } from "../offline/offlineLibraryStore";
import { useRemovePlaylistSelection } from "../hooks/useLibraryMutations";
import { FaSpotify } from "react-icons/fa";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { useLongPress } from "@/shared/hooks/useLongPress";
import TrackGridCard from "@/features/player/ui/TrackGridCard";
import { getImportedPlaylistMeta } from "../services/import/importedPlaylistMeta";
import { addYandexPlaylistToLikes } from "../services/import/sources/yandexMusic/yandexMusicImport";
import { readPlaylistSource, stripCoverMarker, withDescriptionText } from "../services/playlistCoverMarker";
import { playlistDisplayTitle } from "../services/playlistDisplayTitle";
import { fullSizePlaylistCover, getPlaylistCover, hasCustomPlaylistCover, imageFileToCover, setPlaylistCover, syncPlaylistCover } from "../services/playlistCovers";
import { notifyLibraryChanged } from "../hooks/usePlaylists";
import { diag } from "@/shared/platform/diag";
import Button from "@/shared/ui/Button";
import Dialog from "@/shared/ui/Dialog";
import SongCardWithMenu from "@/features/player/ui/SongCardWithMenu";
import CoverImage from "@/features/covers/ui/CoverImage";
import { useModalStore } from "../store/modalStore";
import {
  usePlaylist,
  useLikedTracksProgressively,
  useReorderPlaylistTracks,
} from "../hooks";
import { useListReorder } from "@/shared/hooks";
import { playerEngine, usePlayerStore } from "@/features/player";
import type { Track } from "@/shared/types";
import { useTranslation } from "@/languages";
import { api, toTrackSnapshot } from "@/shared/api";
import { useIsContentTransparent } from "@/features/settings/store/customizationStore";
import { useLocalTracks } from "@/features/local/hooks/useLocalTracks";
import { isLocalPlaylistItemId, withLocalAvailability } from "@/features/local/localPlaylistTracks";
import { useTrackTagFilter } from "../services/trackTags";
import TrackTagFilters from "./TrackTagFilters";
import { sortPlaylistTracks, type PlaylistSort } from "../services/sortPlaylistTracks";
import LikedCover from "./LikedCover";
import {
  useTrackSearch,
  TrackSearchField,
  TrackSearchEmpty,
} from "./TrackSearch";

const LIST_ROW_HEIGHT = 64;
const GRID_COLUMN_MIN = 160;
const GRID_COLUMN_GAP = 16;
const GRID_ROW_HEIGHT = 220; // Up to 168px of artwork plus two lines of text.
const GRID_ROW_GAP = 18;
const GRID_TOP_PADDING = 20;

interface TrackItemProps {
  viewIndex?: number;
  rowNumber?: number;
  track: Track;
  playlistId?: string;
  playlistTitle: string;
  playbackContext: string;
  playlistCoverUrl: string;
  allTracks: Track[];
  style?: React.CSSProperties;
  showReorderHandle?: boolean;
  hideMenuTrigger?: boolean;
  onGrabStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  highlight?: string;
  isCurrent?: boolean;
  showLikedDate?: boolean;
  showLikedDateInMenu?: boolean;
  onSelectTrack?: (id: string) => void;
}

function YandexPlaylistLikesButton({ id, disabled }: { id: string; disabled: boolean }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const addToLikes = async () => {
    setBusy(true);
    try {
      const { added, failed } = await addYandexPlaylistToLikes(id);
      toast(t("settings.yandex_music.likes_complete", { added, failed }), failed ? "error" : "checkmark");
    } catch {
      toast(t("settings.yandex_music.likes_failed"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button type="button" variant="secondary" size="sm" disabled={disabled || busy} onClick={() => void addToLikes()}>
      <HeartFill size={15} />
      {busy ? t("settings.yandex_music.progress_saving") : t("settings.yandex_music.add_to_likes")}
    </Button>
  );
}

function albumTitleOf(track: Track): string {
  const album = (track as { album?: unknown }).album;
  if (typeof album === "string") return album;
  if (album && typeof album === "object" && "title" in album) return String((album as { title?: string }).title ?? "");
  return "";
}

function formatLikedDate(value: Track["likedAt"], locale: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function formatLikedDateRelative(value: Track["likedAt"], locale: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  const seconds = (date.getTime() - Date.now()) / 1000;
  const absolute = Math.abs(seconds);
  const [unit, divisor]: [Intl.RelativeTimeFormatUnit, number] = absolute >= 365 * 86400
    ? ["year", 365 * 86400]
    : absolute >= 30 * 86400
      ? ["month", 30 * 86400]
      : absolute >= 7 * 86400
        ? ["week", 7 * 86400]
        : absolute >= 86400
          ? ["day", 86400]
          : absolute >= 3600
            ? ["hour", 3600]
            : absolute >= 60
              ? ["minute", 60]
              : ["second", 1];
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(seconds / divisor), unit);
}

const TrackItem = memo(function TrackItem({
  viewIndex,
  rowNumber,
  track,
  playlistId,
  playlistTitle,
  playbackContext,
  playlistCoverUrl,
  allTracks,
  style,
  showReorderHandle,
  hideMenuTrigger,
  onGrabStart,
  highlight,
  isCurrent,
  showLikedDate,
  showLikedDateInMenu,
  onSelectTrack,
}: TrackItemProps) {
  const { toast } = useToast();
  const { t, locale } = useTranslation();
  const isMobile = useIsMobile();
  const { style: holdStyle, onTouchStart, onContextMenuCapture, ...hold } = useLongPress(
    () => onSelectTrack?.(track.playlistItemId ?? track.id),
    Boolean(onSelectTrack),
  );
  const handlePlay = useCallback(() => {
    if (typeof window !== "undefined" && window.__linerWasDragging) return;
    if (track.onlyOnDevice) {
      toast(t("local.only_on_device_toast", { device: track.onlyOnDevice }), "info", { description: track.title });
      return;
    }
    playerEngine.playTrack(
      track,
      allTracks,
      playbackContext,
      playlistCoverUrl,
    );
  }, [track, allTracks, playbackContext, playlistCoverUrl, toast, t]);

  const addToQueue = useCallback(() => {
    if (track.onlyOnDevice) return;
    playerEngine.addToQueue(track);
    toast(t("common.added_to_queue"), "checkmark", {
      description: track.artists ? `${track.title} — ${track.artists}` : track.title,
    });
  }, [track, toast, t]);

  const card = (
      <SongCardWithMenu
        id={track.id}
        rowNumber={rowNumber}
        title={track.title?.trim() ? track.title : t("player.track_unavailable_title")}
        artists={track.artists}
        artistId={track.artistId}
        artistList={track.artistList}
        coverUrl={track.coverUrl || playlistCoverUrl}
        playlistId={playlistId}
        playlistItemId={track.playlistItemId}
        playlistTitle={playlistTitle}
        showLikeButton={Boolean(playlistId) && !hideMenuTrigger}
        hideMenuTrigger={hideMenuTrigger}
        openMenuOnHold={!onSelectTrack}
        showReorderHandle={showReorderHandle}
        onGrabStart={onGrabStart}
        highlight={highlight}
        isCurrent={isCurrent}
        albumTitle={albumTitleOf(track)}
        addedDate={showLikedDate ? formatLikedDate(track.likedAt, locale) : undefined}
        addedDateTooltip={showLikedDate ? formatLikedDateRelative(track.likedAt, locale) : undefined}
        addedDateLabel={showLikedDateInMenu ? formatLikedDate(track.likedAt, locale) : undefined}
        duration={
          track.durationMs
            ? `${Math.floor(track.durationMs / 60000)}:${String(
                Math.floor((track.durationMs % 60000) / 1000),
              ).padStart(2, "0")}`
            : undefined
        }
        durationMs={track.durationMs}
        explicit={track.explicit}
        onPlay={handlePlay}
        unavailableNote={
          track.onlyOnDevice ? t("local.only_on_device", { device: track.onlyOnDevice }) : undefined
        }
      />
  );

  return (
    <div
      {...(onSelectTrack ? hold : undefined)}
      className={isMobile ? undefined : "[&_[data-track-menu-trigger]]:!bg-transparent [&_[data-track-menu-trigger]]:!backdrop-filter-none"}
      style={onSelectTrack ? { ...style, ...holdStyle } : style}
      data-reorder-item
      data-track-view-index={viewIndex}
      onTouchStart={onSelectTrack ? (event) => {
        if (!(event.target as Element).closest("button, a, [data-prevent-drag]")) onTouchStart(event);
      } : undefined}
      onContextMenuCapture={onSelectTrack ? (event) => {
        onContextMenuCapture(event);
        if (event.defaultPrevented) event.stopPropagation();
      } : undefined}
    >
      {isMobile && !track.onlyOnDevice ? (
        <SwipeToQueue label={t("common.add_to_queue")} onAddToQueue={addToQueue}>
          {card}
        </SwipeToQueue>
      ) : card}
    </div>
  );
});
function LibraryPlaylistContent() {
  const [searchParams] = useSearchParams();
  const id = searchParams.get("id");
  const isLikesMode = id === "likes";
  const decodedId = id ? decodeURIComponent(id) : null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const hasTopRightWindowControls = !isMobile && Boolean(window.linerElectron && window.linerElectron.platform !== "darwin");
  const reduceMotion = useReducedMotion();
  const { t, locale } = useTranslation();
  const hasCustomBg = useIsContentTransparent();

  const [editingField, setEditingField] = useState<"title" | "description" | null>(null);
  const isEditingTitle = editingField === "title";
  const isEditingDescription = editingField === "description";
  const [isPlaylistEditMode, setIsPlaylistEditMode] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const removeSelection = useRemovePlaylistSelection();
  const selectionDrag = useRef<{ pointerId: number; index: number; checked: boolean } | null>(null);
  const selectionOpenedByHold = useRef(false);

  const stopSelecting = () => {
    selectionDrag.current = null;
    setSelectedIds(new Set());
    setSelecting(false);
  };
  const reorderTracks = useReorderPlaylistTracks();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const descriptionRef = useRef<HTMLParagraphElement>(null);

  const {
    data: playlistDetail,
    isLoading: playlistLoading,
    error: playlistError,
  } = usePlaylist(isLikesMode ? null : decodedId);

  const { data: likesData, isLoading: likesLoading } = useLikedTracksProgressively();
  const likesOwner = useAuthStore(state => state.user?.username || state.user?.displayName);
  const downloads = useOfflineLibraryStore(state => state.downloads);
  const downloadsLoaded = useOfflineLibraryStore(state => state.loaded);
  useEffect(() => {
    if (isLikesMode) void useOfflineLibraryStore.getState().refresh().catch(() => {});
  }, [isLikesMode]);
  const downloadedLikes = useMemo(() => {
    if (!isLikesMode) return 0;
    const likedIds = new Set(likesData.tracks.map(track => track.id));
    return downloads.filter(entry => entry.byteSize > 0 && likedIds.has(entry.track.id)).length;
  }, [downloads, isLikesMode, likesData]);
  const totalLikes = Math.max(likesData.total, likesData.tracks.length);

  const isLoading = isLikesMode ? likesLoading : playlistLoading;

  // where the playlist was imported from (kept on this device)
  const [importMeta, setImportMeta] = useState(() => getImportedPlaylistMeta(isLikesMode ? null : decodedId));
  useEffect(() => {
    const refresh = () => setImportMeta(getImportedPlaylistMeta(isLikesMode ? null : decodedId));
    refresh();
    window.addEventListener("library:changed", refresh);
    return () => window.removeEventListener("library:changed", refresh);
  }, [decodedId, isLikesMode]);
  const currentTrackId = usePlayerStore((st) => st.currentTrack?.id ?? null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [coverDialogOpen, setCoverDialogOpen] = useState(false);
  const [coverSaving, setCoverSaving] = useState(false);
  const [trackView, setTrackViewState] = useState<"list" | "grid">(() => {
    try {
      return localStorage.getItem("lane_tracks_view") === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });
  const [viewAnimating, setViewAnimating] = useState(false);
  const viewAnchor = useRef<number | null>(null);

  const { records: localRecords } = useLocalTracks();

  // memoized: a fresh track array on every render made every row, the search
  // and the reorder hook redo their work, which froze big liked lists
  const viewData = useMemo(() => {
    if (isLikesMode) {
      if (!likesData) return null;
      // the user's own files liked on another device are greyed out here
      const tracks = withLocalAvailability(likesData.tracks, localRecords);
      return {
        title: t("playlist.liked_songs"),
        bio: "",
        coverUrl: "",
        coverUrls: [] as string[],
        tracks,
        revision: 0,
      };
    }
    if (!playlistDetail) return null;
    const bio = stripCoverMarker(playlistDetail.description);
    return {
      title: playlistDisplayTitle({ ...playlistDetail, id: decodedId ?? undefined }, t) || t("playlist.untitled_playlist"),
      bio,
      coverUrl: playlistDetail.coverUrl || "",
      coverUrls:
        playlistDetail.coverUrls ??
        (playlistDetail.coverUrl ? [playlistDetail.coverUrl] : []),
      tracks: withLocalAvailability(playlistDetail.tracks, localRecords),
      revision: playlistDetail.revision,
    };
  }, [isLikesMode, likesData, playlistDetail, localRecords, decodedId, t]);

  useLayoutEffect(() => {
    if (!editingField) return;
    const field = editingField === "title" ? titleRef.current : descriptionRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [editingField]);

  const trackListContainerRef = useRef<HTMLDivElement>(null);
  const [optimisticTracks, setOptimisticTracks] = useState<Track[] | null>(null);

  useEffect(() => {
    setIsPlaylistEditMode(false);
    stopSelecting();
  }, [decodedId]);

  useEffect(() => {
    setOptimisticTracks(null);
  }, [viewData?.revision, playlistDetail?.tracks, decodedId]);

  const allTracks = useMemo(() => {
    return optimisticTracks ?? viewData?.tracks ?? [];
  }, [optimisticTracks, viewData?.tracks]);

  const showTrackTags = isMobile && isLikesMode && !isPlaylistEditMode && allTracks.length > 0;
  const { activeTag, setActiveTag, counts, filteredTracks: currentTracks } = useTrackTagFilter(allTracks, showTrackTags);

  const [sort, setSort] = useState<PlaylistSort>("default");
  useEffect(() => setSort("default"), [decodedId]);
  // Editing playlist order always uses the stored order.
  const activeSort = isMobile || isPlaylistEditMode ? "default" : sort;
  const orderedTracks = useMemo(
    () => sortPlaylistTracks(currentTracks, activeSort, locale, isLikesMode),
    [currentTracks, activeSort, locale, isLikesMode],
  );

  // tracks from another device's files are shown but never queued here
  const playableTracks = useMemo(
    () => (orderedTracks.some((track) => track.onlyOnDevice) ? orderedTracks.filter((track) => !track.onlyOnDevice) : orderedTracks),
    [orderedTracks],
  );

  const search = useTrackSearch(orderedTracks, id);
  const isFiltering = search.matches !== null || activeTag !== null;
  const visibleTracks = useMemo(
    () => search.matches ?? orderedTracks.map((track, index) => ({ track, index })),
    [search.matches, orderedTracks],
  );

  const canSelectTracks = useMemo(() => allTracks.some((track) => !track.onlyOnDevice), [allTracks]);
  const canEditOrder = useMemo(
    () => !isLikesMode && Boolean(decodedId) && !isFiltering
      && currentTracks.some((track) => track.playlistItemId && !isLocalPlaylistItemId(track.playlistItemId)),
    [isLikesMode, decodedId, isFiltering, currentTracks],
  );
  const totalDurationMs = useMemo(
    () => viewData?.tracks.reduce((sum, track) => sum + (track.durationMs || 0), 0) ?? 0,
    [viewData?.tracks],
  );
  const selectedTracks = useMemo(() => {
    if (!selectedIds.size) return [];
    return allTracks.filter((track) => selectedIds.has(track.playlistItemId ?? track.id) && !track.onlyOnDevice);
  }, [allTracks, selectedIds]);

  const startSelectingTrack = useCallback((id: string) => {
    selectionOpenedByHold.current = true;
    setSelectedIds(new Set([id]));
    setSelecting(true);
  }, []);

  const setSelectionRange = (start: number, end: number, checked: boolean) => {
    const ids = visibleTracks.slice(Math.min(start, end), Math.max(start, end) + 1)
      .filter(({ track }) => !track.onlyOnDevice).map(({ track }) => track.playlistItemId ?? track.id);
    setSelectedIds((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const moveSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = selectionDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-selection-index]");
    if (!row || !event.currentTarget.contains(row)) return;
    const index = Number(row.dataset.selectionIndex);
    if (index === drag.index) return;
    setSelectionRange(drag.index, index, drag.checked);
    drag.index = index;
  };

  const endSelectionDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (selectionDrag.current?.pointerId === event.pointerId) selectionDrag.current = null;
  };

  // results start at the top, not wherever the full list was scrolled to
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [search.activeQuery, activeSort]);

  const handleSearchSubmit = useCallback(() => {
    const first = search.matches?.find((match) => !match.track.onlyOnDevice);
    if (!first || !viewData) return;
    const context = decodedId ? `playlist:${decodedId}` : viewData.title;
    playerEngine.playTrack(first.track, playableTracks, context, viewData.coverUrl);
  }, [search.matches, viewData, decodedId, playableTracks]);

  const handlePlayAll = useCallback(() => {
    if (!playableTracks.length || !viewData) return;
    const context = decodedId ? `playlist:${decodedId}` : viewData.title;
    playerEngine.clearQueue();
    playerEngine.playTrack(
      playableTracks[0],
      playableTracks,
      context,
      viewData.coverUrl,
    );
  }, [playableTracks, viewData, decodedId]);

  const handleShufflePlay = useCallback(() => {
    if (!playableTracks.length || !viewData) return;
    const context = decodedId ? `playlist:${decodedId}` : viewData.title;
    playerEngine.clearQueue();
    void playerEngine.playShuffled(
      playableTracks,
      context,
      viewData.coverUrl,
    );
  }, [playableTracks, viewData, decodedId]);

  const { toast } = useToast();
  const handlePlayTile = useCallback((track: Track) => {
    if (!viewData) return;
    if (track.onlyOnDevice) {
      toast(t("local.only_on_device_toast", { device: track.onlyOnDevice }), "info", { description: track.title });
      return;
    }
    playerEngine.playTrack(track, playableTracks, decodedId ? `playlist:${decodedId}` : viewData.title, viewData.coverUrl);
  }, [viewData, toast, t, playableTracks, decodedId]);
  const [addedToQueue, setAddedToQueue] = useState(false);

  const handleAddToQueue = useCallback(() => {
    if (!playableTracks.length || !viewData) return;
    for (const track of playableTracks) {
      playerEngine.addToQueue(track);
    }
    const playlistTitle = viewData.title || t("playlist.untitled_playlist");
    toast(t("playlist.added_to_queue"), "info", {
      description: playlistTitle,
    });
    setAddedToQueue(true);
    const timer = setTimeout(() => {
      setAddedToQueue(false);
    }, 1200);
    return () => clearTimeout(timer);
  }, [playableTracks, viewData, toast, t]);

  const handleReorderCommit = useCallback(
    (fromIndex: number, toIndex: number, movingTrack: Track) => {
      if (!decodedId || !viewData || isLikesMode) return;
      if (fromIndex === toIndex || !movingTrack.playlistItemId) return;

      const nextList = [...currentTracks];
      const [item] = nextList.splice(fromIndex, 1);
      nextList.splice(toIndex, 0, item);

      const nextItem = nextList[toIndex + 1];
      const beforeItemId = nextItem ? (nextItem.playlistItemId ?? null) : null;

      setOptimisticTracks(nextList);

      reorderTracks.mutate({
        playlistId: decodedId,
        itemId: movingTrack.playlistItemId,
        beforeItemId,
        revision: viewData.revision,
      });
    },
    [currentTracks, decodedId, isLikesMode, reorderTracks, viewData],
  );

  const {
    isDragging,
    dragIndex,
    dropIndex,
    draggedItem,
    pointerPos,
    grabOffset,
    itemWidth,
    handleCardGrab,
  } = useListReorder<Track>({
    items: currentTracks,
    scrollContainerRef: scrollRef,
    listContainerRef: trackListContainerRef,
    itemHeight: LIST_ROW_HEIGHT,
    onReorder: handleReorderCommit,
    edgeThreshold: 80,
    maxScrollSpeed: 22,
  });

  const showTrackGrid = !isMobile && trackView === "grid" && !isPlaylistEditMode;
  const showListHeading = isLikesMode && !selecting && !isMobile && trackView === "list" && currentTracks.length > 0;
  const hasPlaylist = Boolean(viewData);
  const [gridColumns, setGridColumns] = useState(1);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || isMobile) return;
    const updateColumns = () => {
      const columns = Math.floor((scroller.clientWidth + GRID_COLUMN_GAP) / (GRID_COLUMN_MIN + GRID_COLUMN_GAP));
      setGridColumns(Math.max(1, columns));
    };
    updateColumns();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateColumns);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [hasPlaylist, isMobile]);

  // The list starts below the filters, and on mobile below the page header as well.
  const [mobileListScrollMargin, setMobileListScrollMargin] = useState(0);
  useLayoutEffect(() => {
    if (!isMobile) return;
    const list = trackListContainerRef.current;
    const scroller = scrollRef.current;
    if (!list || !scroller) return;
    const margin = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    setMobileListScrollMargin((prev) => (Math.abs(prev - margin) > 0.5 ? margin : prev));
  });
  const listScrollMargin = isMobile ? mobileListScrollMargin : 8 + (showListHeading ? 38 : 0);

  const getRowKey = useCallback((index: number) => {
    if (showTrackGrid) return index;
    const track = visibleTracks[index]?.track;
    return track?.playlistItemId ?? track?.id ?? index;
  }, [showTrackGrid, visibleTracks]);
  const rowVirtualizer = useVirtualizer({
    scrollMargin: showTrackGrid ? GRID_TOP_PADDING : listScrollMargin,
    count: showTrackGrid ? Math.ceil(visibleTracks.length / gridColumns) : visibleTracks.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => showTrackGrid ? GRID_ROW_HEIGHT : LIST_ROW_HEIGHT,
    gap: showTrackGrid ? GRID_ROW_GAP : 0,
    overscan: showTrackGrid ? 2 : 25,
    getItemKey: getRowKey,
  });

  const setTrackView = useCallback((view: "list" | "grid") => {
    if (view === trackView) return;
    const scroller = scrollRef.current;
    viewAnchor.current = null;
    if (scroller && scroller.scrollTop > 1) {
      const top = scroller.getBoundingClientRect().top;
      const firstVisible = Array.from(scroller.querySelectorAll<HTMLElement>("[data-track-view-index]"))
        .find(item => item.getBoundingClientRect().bottom > top + 1);
      const index = Number(firstVisible?.dataset.trackViewIndex);
      if (Number.isInteger(index)) viewAnchor.current = index;
    }
    setViewAnimating(!reduceMotion);
    setTrackViewState(view);
    try { localStorage.setItem("lane_tracks_view", view); } catch {}
  }, [trackView, reduceMotion]);

  useLayoutEffect(() => {
    const index = viewAnchor.current;
    viewAnchor.current = null;
    const scroller = scrollRef.current;
    if (index === null || !scroller) return;
    rowVirtualizer.scrollToIndex(showTrackGrid ? Math.floor(index / gridColumns) : index, { align: "start" });
  }, [showTrackGrid, gridColumns, rowVirtualizer]);

  const savePlaylistCover = useCallback(async (playlistId: string, cover: string | null) => {
    try {
      await syncPlaylistCover(playlistId, cover);
    } catch (error) {
      if (!cover) throw error;
      setPlaylistCover(playlistId, cover, { notify: false });
      toast(t("playlist.cover_local_only"), "info");
    } finally {
      notifyLibraryChanged();
    }
  }, [t, toast]);

  const targetScrollTopRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const handleTopWheel = useCallback((e: React.WheelEvent) => {
    const container = scrollRef.current;
    if (!container) return;

    const maxScroll = container.scrollHeight - container.clientHeight;
    if (maxScroll <= 0) return;

    const current = targetScrollTopRef.current ?? container.scrollTop;
    const target = Math.max(0, Math.min(maxScroll, current + e.deltaY));
    targetScrollTopRef.current = target;

    if (rafIdRef.current === null) {
      const step = () => {
        if (!scrollRef.current || targetScrollTopRef.current === null) {
          rafIdRef.current = null;
          return;
        }
        const now = scrollRef.current.scrollTop;
        const diff = targetScrollTopRef.current - now;
        if (Math.abs(diff) < 0.5) {
          scrollRef.current.scrollTop = targetScrollTopRef.current;
          targetScrollTopRef.current = null;
          rafIdRef.current = null;
          return;
        }
        scrollRef.current.scrollTop = now + diff * 0.25;
        rafIdRef.current = requestAnimationFrame(step);
      };
      rafIdRef.current = requestAnimationFrame(step);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  const isReady = !isLoading && !!viewData;
  const startEditingOrder = () => {
    stopSelecting();
    setIsPlaylistEditMode(true);
  };
  const actionVariant = hasCustomBg ? "glass-action" : "outline";
  const renderTrackOptions = () => {
    if (isPlaylistEditMode) {
      return (
        <Button type="button" variant={actionVariant} size="sm" className="shrink-0" onClick={() => setIsPlaylistEditMode(false)}>
          <CheckLine size={17} aria-hidden="true" />
          {t("playlist.save_order")}
        </Button>
      );
    }
    if (selecting || !allTracks.length) return null;
    const sortOptions: Record<PlaylistSort, { label: string; Icon: IconType }> = {
      default: { label: t("playlist.sort_default"), Icon: LuArrowUpWideNarrow },
      date: { label: t("playlist.sort_date"), Icon: LuCalendarDays },
      title: { label: t("library.sort_title"), Icon: LuArrowDownAZ },
      duration: { label: t("playlist.sort_duration"), Icon: LuClock },
      popularity: { label: t("playlist.sort_popularity"), Icon: LuTrendingUp },
    };
    return (
      <DropdownMenu
        align="end"
        trigger={(
          <Button type="button" variant={actionVariant} size="icon" className="!h-8 !w-11 shrink-0 !p-0"
            aria-label={t("library.sort_by")} title={t("library.sort_by")}>
            <LuArrowUpWideNarrow size={16} aria-hidden="true" />
          </Button>
        )}
        items={[
          ...(Object.keys(sortOptions) as PlaylistSort[]).map(id => {
            const { label, Icon } = sortOptions[id];
            return {
              id,
              label,
              icon: id === activeSort
                ? <CheckLine size={16} aria-hidden="true" />
                : <Icon size={16} aria-hidden="true" />,
              onClick: () => setSort(id),
            };
          }),
          { id: "list", label: t("common.list"), icon: trackView === "list" ? <CheckLine size={16} /> : <MenuLine size={16} />, separatorBefore: true, onClick: () => setTrackView("list") },
          { id: "grid", label: t("common.grid"), icon: trackView === "grid" ? <CheckLine size={16} /> : <GridLine size={16} />, onClick: () => setTrackView("grid") },
          ...(canSelectTracks ? [{ id: "select-tracks", label: t("playlist.select_tracks"), icon: <LuPencil size={15} />, separatorBefore: true, onClick: () => setSelecting(true) }] : []),
          ...(canEditOrder ? [{ id: "edit-order", label: t("playlist.edit_order"), icon: <LuListOrdered size={16} aria-hidden="true" />, onClick: startEditingOrder }] : []),
        ]}
      />
    );
  };

  if (!isLoading && !viewData) {
    return (
      <div className="h-full w-full bg-transparent flex items-center justify-center">
        <span className="text-text-secondary">
          {isLikesMode
            ? t("playlist.likes_empty")
            : t("playlist.not_found")}
        </span>
      </div>
    );
  }

  const actionSize = `${isMobile ? "!size-9" : "!size-8"} shrink-0 !p-0`;
  const playbackDisabled = !(isMobile ? currentTracks.length : playableTracks.length);
  const searchProps = {
    search,
    totalCount: currentTracks.length,
    placeholder: t("track_search.placeholder_playlist"),
    glass: hasCustomBg,
    onSubmit: handleSearchSubmit,
  };
  const playAllButton = (
    <Button
      type="button"
      size="sm"
      variant={hasCustomBg ? "glass-primary" : "primary"}
      onClick={handlePlayAll}
      disabled={playbackDisabled}
      className={isMobile ? "w-full !h-9 !text-[13.5px]" : "min-w-[140px]"}
    >
      <PlayFill size={isMobile ? 16 : 15} className="shrink-0" aria-hidden="true" />
      {t("common.play_all")}
    </Button>
  );
  const shuffleButton = (
    <Button type="button" variant={actionVariant} size="icon" className={isMobile ? actionSize : "!h-8 !w-11 shrink-0 !p-0"}
      onClick={handleShufflePlay} disabled={playbackDisabled}
      aria-label={t("common.shuffle")} title={t("common.shuffle")}>
      <LuShuffle size={isMobile ? 16 : 15} aria-hidden="true" />
    </Button>
  );
  const queueButton = (
    <Button type="button" variant={actionVariant} size="sm"
      className={isMobile ? "!h-9 min-w-0 flex-auto !px-3 !text-[13px]" : "shrink-0"}
      onClick={handleAddToQueue} disabled={playbackDisabled}
      aria-label={t("common.add_to_queue")} title={t("common.add_to_queue")}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={addedToQueue ? "check" : "add"}
          initial={{ opacity: 0, scale: 0.5 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.5 }}
          transition={{ duration: 0.08 }}
          className={`flex ${addedToQueue ? "text-emerald-400" : ""}`}
          aria-hidden="true"
        >
          {addedToQueue ? <CheckLine size={16} /> : <AddLine size={16} />}
        </motion.span>
      </AnimatePresence>
      <span className="truncate">{t("common.add_to_queue")}</span>
    </Button>
  );

  const playlistMenu = !isLikesMode && decodedId && viewData && playlistDetail?.id === decodedId && (
    <ShareButton
      key={decodedId}
      shareInMenu={!isMobile}
      type="playlist"
      entityId={decodedId}
      snapshot={{ title: viewData.title, coverUrl: viewData.coverUrl }}
      variant={actionVariant}
      className={actionSize}
      publishBeforeShare={playlistDetail.isPublic !== true ? async () => {
        await api.updatePlaylist(decodedId, { isPublic: true });
        notifyLibraryChanged();
      } : undefined}
      extraMenuItems={[
        ...(playlistDetail.isPublic ? [{
          id: "make-private",
          icon: <LuLock size={15} />,
          label: t("sharing.make_private"),
          onClick: async () => {
            try {
              await api.updatePlaylist(decodedId, { isPublic: false });
              notifyLibraryChanged();
            } catch { toast(t("sharing.failed"), "error"); }
          },
        }] : []),
        ...(isMobile ? [{
          id: "edit-order",
          icon: <LuListOrdered size={16} aria-hidden="true" />,
          label: t("playlist.edit_order"),
          separatorBefore: playlistDetail.isPublic,
          disabled: !canEditOrder,
          onClick: startEditingOrder,
        }] : []),
        {
          id: "rename",
          icon: <LuPencil size={15} />,
          label: t("common.rename"),
          separatorBefore: !isMobile,
          onClick: () => setEditingField("title"),
        },
        {
          id: "edit-description",
          icon: <LuText size={15} />,
          label: t("common.edit_description"),
          onClick: () => setEditingField("description"),
        },
        {
          id: "cover",
          icon: <PicLine size={15} />,
          label: t("playlist.change_cover") || "Change cover",
          onClick: () => setCoverDialogOpen(true),
        },
        ...(importMeta?.sourceUrl ? [{
          id: "open-source",
          icon: <LuExternalLink size={15} />,
          label: t("playlist.open_source") || "Open original",
          separatorBefore: true,
          onClick: () => window.open(importMeta.sourceUrl, "_blank", "noopener,noreferrer"),
        }] : []),
        {
          id: "delete",
          icon: <LuTrash2 size={15} />,
          label: t("common.delete"),
          separatorBefore: true,
          danger: true,
          onClick: () => {
            useModalStore.getState().openRemoveFromLibrary({
              id: decodedId,
              title: viewData.title,
              coverUrl: viewData.coverUrl,
              type: "playlist",
              isOwned: true,
            });
          },
        },
      ]}
    />
  );

  const selectionToolbar = selecting && !isPlaylistEditMode && (
    <div
      className={`absolute z-[25] flex flex-wrap items-center gap-2 rounded-[14px] border border-border-primary bg-bg-overlay p-1.5 shadow-lg backdrop-blur-xl ${isMobile
        ? "inset-x-[14px]"
        : "bottom-3 left-1/2 w-max max-w-[calc(100%-24px)] -translate-x-1/2 justify-center"}`}
      style={isMobile ? { bottom: "calc(var(--lane-dock-h, 58px) + 8px)" } : undefined}
      data-no-window-drag
    >
      <span className={`px-2 text-[13px] tabular-nums text-text-secondary ${isMobile ? "mr-auto" : ""}`}>
        {t("common.tracks", { count: selectedTracks.length })}
      </span>
      {!isLikesMode && decodedId && <Button type="button" size="sm" variant="outline" disabled={removeSelection.isPending || !selectedTracks.some(track => track.playlistItemId)} onClick={() => {
        const itemIds = selectedTracks.flatMap(track => track.playlistItemId ? [track.playlistItemId] : []);
        removeSelection.mutate({ playlistId: decodedId, itemIds }, { onSuccess: (failed: number) => {
          if (failed) toast(t("common.failed_to_remove_track"), "error");
          else { toast(t("common.removed_from_playlist"), "info"); stopSelecting(); }
        } });
      }}>{t("common.remove")}</Button>}
      <Button type="button" size="sm" disabled={!selectedTracks.length || removeSelection.isPending} onClick={() => {
        const uniqueTracks = [...new Map(selectedTracks.map(track => [track.id, track])).values()];
        useModalStore.getState().openAddSelectionToPlaylist(uniqueTracks.map(toTrackSnapshot));
      }}>{t("common.add_to_playlist")}</Button>
      <Button type="button" size="sm" variant="outline" className="!w-8 !p-0" disabled={removeSelection.isPending} onClick={stopSelecting} aria-label={t("common.cancel")}><LuX size={16} /></Button>
    </div>
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-transparent">

      {isMobile ? (
        <div className="absolute top-0 left-0 right-0 h-[56px] z-10 flex flex-row items-stretch select-none pointer-events-none">
          <div
            data-window-drag
            onContextMenu={(e) => e.preventDefault()}
            className="w-[328px] shrink-0 h-full pointer-events-auto"
          />
          <div
            data-window-drag
            onContextMenu={(e) => e.preventDefault()}
            onWheel={handleTopWheel}
            className="flex-1 min-w-0 h-full pointer-events-auto"
          />
        </div>
      ) : hasTopRightWindowControls && (
        <div
          data-window-drag
          onContextMenu={(e) => e.preventDefault()}
          onWheel={handleTopWheel}
          className="absolute right-0 top-0 z-10 h-12 w-28 select-none"
        />
      )}
      <input
        ref={coverInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
           if (!file || !decodedId || coverSaving) return;
           setCoverSaving(true);
          try {
             await savePlaylistCover(decodedId, await imageFileToCover(file));
             setCoverDialogOpen(false);
          } catch (error) {
            diag(`[Oryva][PlaylistCover] cover processing failed ${error instanceof Error ? error.message : String(error)}`);
             toast(t("playlist.cover_failed") || "Could not use this image", "error");
           } finally {
             setCoverSaving(false);
          }
        }}
      />
      <Dialog open={coverDialogOpen} onOpenChange={open => { if (!coverSaving) setCoverDialogOpen(open); }} maxWidth={480} aria-labelledby="playlist-cover-dialog-title">
        <div className="px-6 pb-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h3 id="playlist-cover-dialog-title" className="m-0 text-lg font-semibold text-text-primary">{t("playlist.change_cover")}</h3>
            <button type="button" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-white/10 hover:text-text-primary disabled:opacity-50" disabled={coverSaving} onClick={() => setCoverDialogOpen(false)} aria-label={t("common.close")}>
              <LuX size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2">
          <Button type="button" className="min-w-0 !h-auto min-h-11 !whitespace-normal !px-3 !py-2 text-center" disabled={coverSaving} onClick={() => coverInputRef.current?.click()}>
            {t("playlist.change_cover")}
          </Button>
          <Button type="button" variant="outline" className="min-w-0 !h-auto min-h-11 !whitespace-normal !px-3 !py-2 text-center" disabled={coverSaving || !hasCustomPlaylistCover(decodedId)} onClick={async () => {
            if (!decodedId || coverSaving) return;
            setCoverSaving(true);
            try {
              await savePlaylistCover(decodedId, null);
              setCoverDialogOpen(false);
            } catch {
              toast(t("playlist.cover_failed"), "error");
            } finally {
              setCoverSaving(false);
            }
          }}>
            {t("playlist.reset_cover")}
          </Button>
          </div>
        </div>
      </Dialog>
      <div className="relative z-1 grid grid-cols-1 w-full h-full min-h-0 overflow-hidden">
        {viewData && (
          <div
            className={`col-start-1 row-start-1 w-full h-full min-h-0 overflow-hidden transition-opacity duration-200 ease-out ${
              isReady ? "opacity-100" : "opacity-0 pointer-events-none"
            }`}
          >
            <div
              ref={isMobile ? scrollRef : undefined}
              className={
                isMobile
                  ? "lane-vertical-scroll relative z-10 flex flex-col gap-[4px] px-[14px] h-full w-full min-h-0 overflow-y-auto overflow-x-hidden box-border"
                   : "relative z-10 flex flex-col items-stretch px-[16px] h-full w-full min-h-0 box-border [--lane-playlist-cover-size:168px]"
              }
            >
              <div
                className={`w-full shrink-0 ${isMobile
                  ? "pb-2 pt-[56px]"
                  : "pt-2 pb-1 [&_[data-entity-cover]]:!h-auto [&_[data-entity-cover]]:!w-[var(--lane-playlist-cover-size)] [&_[data-entity-cover]]:max-w-full"
                } ${hasTopRightWindowControls ? "md:[&_[data-entity-title]]:pr-24 md:[&_[data-entity-subtitle]]:pr-24" : ""}`}
                data-no-window-drag
                onWheel={isMobile ? undefined : handleTopWheel}
              >
                <EntitySidebar
                  layout="hero"
                  stretchMobile
                coverClassName={
                  hasCustomBg && (viewData.coverUrls?.length ?? (viewData.coverUrl ? 1 : 0)) === 0
                    ? "apple-glass-static pointer-events-none"
                    : undefined
                }
                cover={(() => {
                    const customCover = getPlaylistCover(isLikesMode ? null : decodedId);
                    const urls = customCover
                      ? [customCover]
                      : viewData.coverUrls ??
                        (viewData.coverUrl ? [viewData.coverUrl] : []);
                    if (urls.length === 0) {
                      return isLikesMode ? (
                        <LikedCover />
                      ) : (
                        <PlaylistFill size={48} className={hasCustomBg ? "text-white" : "text-border-alpha-33"} />
                      );
                    }
                    if (urls.length === 1) {
                      return (
                        <CoverImage
                          src={fullSizePlaylistCover(urls[0])}
                          fallbackSrc={viewData.tracks.find(track => track.coverUrl && track.coverUrl !== urls[0])?.coverUrl}
                          alt={viewData.title}
                          fill
                          sizes="280px"
                          className="object-cover"
                          draggable={false}
                          unoptimized
                        />
                      );
                    }
                    const cells = urls.slice(0, 4);
                    return (
                      <div className="absolute inset-0 grid grid-cols-2 gap-[1.5px] bg-border-alpha-8">
                        {cells.map((url, i) => {
                          const spanFull = cells.length === 3 && i === 0;
                          return (
                            <div
                              key={i}
                              className={`relative overflow-hidden${spanFull ? " row-span-2" : ""}`}
                            >
                              <CoverImage
                                 src={fullSizePlaylistCover(url)}
                                alt={`${viewData.title} cover ${i + 1}`}
                                fill
                                sizes="140px"
                                className="object-cover"
                                draggable={false}
                                unoptimized
                              />
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                title={
                  <h1
                    ref={titleRef}
                     className={`${SIDEBAR_TITLE_CLASS} ${
                       isLikesMode
                         ? ""
                         : `w-fit max-w-full cursor-text outline-none ${isMobile ? "mx-auto" : ""}`
                       } ${isEditingTitle ? "!block !overflow-visible wrap-anywhere" : ""}`}
                      contentEditable={isLikesMode ? false : isEditingTitle}
                      suppressContentEditableWarning
                      onBlur={(e) => {
                        if (!isEditingTitle) return;
                        const title = e.currentTarget.textContent?.trim();
                        if (title && decodedId && title !== viewData.title) {
                          void api
                            .updatePlaylist(decodedId, { title })
                            .then(() =>
                              window.dispatchEvent(new Event("library:changed")),
                            );
                        }
                         setEditingField(field => field === "title" ? null : field);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                        if (e.key === "Escape") {
                          e.currentTarget.textContent = viewData.title;
                          e.currentTarget.blur();
                        }
                      }}
                      onClick={() => {
                         if (!isLikesMode) setEditingField("title");
                      }}
                    >
                      {viewData.title}
                    </h1>
                  }
                  subtitle={
                    isLikesMode ? (likesOwner ? <p className={SIDEBAR_SUBTITLE_CLASS}>{likesOwner}</p> : undefined) : viewData.bio || isEditingDescription ? (
                      <p
                        ref={descriptionRef}
                         className={`${SIDEBAR_SUBTITLE_CLASS} w-fit max-w-full cursor-text outline-none empty:min-h-[21px] ${
                           isMobile ? "mx-auto" : ""
                         } ${
                           isEditingDescription ? "!block !overflow-visible min-w-[8ch] wrap-anywhere" : ""
                         }`}
                        contentEditable={isEditingDescription}
                        suppressContentEditableWarning
                        onBlur={(e) => {
                          if (!isEditingDescription) return;
                          const next = e.currentTarget.textContent?.trim() ?? "";
                          if (decodedId && next !== viewData.bio) {
                            try {
                              // Keep the old description and cover if the complete edit exceeds the API limit.
                              const nextDescription = withDescriptionText(playlistDetail?.description, next);
                              if (nextDescription.length <= 2_000) {
                                void api.updatePlaylist(decodedId, { description: nextDescription }).then(() => window.dispatchEvent(new Event("library:changed")));
                              } else {
                                toast(t("playlist.description_too_long"), "error");
                              }
                            } catch {
                              toast(t("playlist.description_too_long"), "error");
                            }
                          }
                           setEditingField(field => field === "description" ? null : field);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                          if (e.key === "Escape") {
                            e.currentTarget.textContent = viewData.bio;
                            e.currentTarget.blur();
                          }
                        }}
                         onClick={() => setEditingField("description")}
                      >
                        {viewData.bio}
                      </p>
                    ) : (
                      <button
                        type="button"
                         onClick={() => setEditingField("description")}
                        className="cursor-pointer border-0 bg-transparent p-0 text-left text-[13px] font-[400] text-text-tertiary transition-colors hover:text-text-primary"
                        style={{ fontFamily: "var(--font-inter), sans-serif" }}
                      >
                        {t("common.add_description")}
                      </button>
                    )
                  }
                  meta={
                    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-text-tertiary ${isMobile ? "justify-center" : ""}`}>
                      {importMeta?.source === "spotify" && importMeta.sourceUrl && (
                        <button
                          type="button"
                          onClick={() => window.open(importMeta.sourceUrl, "_blank", "noopener,noreferrer")}
                          title={t("playlist.open_source") || "Open original"}
                          className={`inline-flex h-[26px] items-center gap-[6px] rounded-md px-[8px] text-[12px] font-[400] select-none cursor-pointer transition-colors ${
                            hasCustomBg
                              ? "apple-glass-pill"
                              : "bg-bg-panel border border-border-primary/40 text-text-tertiary hover:text-text-primary"
                          }`}
                        >
                          <FaSpotify size={12} className="shrink-0" />
                          <span>{importMeta.owner ? `Spotify · ${importMeta.owner}` : "Spotify"}</span>
                        </button>
                      )}
                      {decodedId && readPlaylistSource(playlistDetail?.description) === "yandex" && (
                        <YandexPlaylistLikesButton key={decodedId} id={decodedId} disabled={allTracks.length === 0} />
                      )}
                      <div className="inline-flex flex-wrap items-center justify-center gap-[6px] tabular-nums">
                        <LuMusic size={13} aria-hidden="true" />
                        <span>{t("common.tracks", { count: isLikesMode ? totalLikes : allTracks.length })}</span>
                        <span aria-hidden="true" className="opacity-60">·</span>
                        <span>
                          {(() => {
                             const totalMins = Math.floor(totalDurationMs / 60000);
                             const totalSecs = Math.floor((totalDurationMs % 60000) / 1000);
                            const duration = totalMins >= 60
                              ? `${Math.floor(totalMins / 60)} ${t("playlist.hr")} ${totalMins % 60} ${t("playlist.min")}`
                              : `${totalMins} ${t("playlist.min")} ${totalSecs} ${t("playlist.sec")}`;
                            return duration;
                          })()}
                        </span>
                      </div>
                      {isLikesMode && downloadsLoaded && downloadedLikes > 0 && (
                        <div className="inline-flex items-center gap-[6px] tabular-nums">
                          <LuDownload size={13} aria-hidden="true" />
                          <span>{t("playlist.likes_downloaded", { done: downloadedLikes, total: totalLikes })}</span>
                        </div>
                      )}
                    </div>
                  }
                  primaryAction={isMobile ? (
                    <div className="flex flex-col gap-2">
                      {playAllButton}
                      <div className="flex flex-wrap items-center gap-2">
                        {queueButton}
                        {shuffleButton}
                        {isPlaylistEditMode ? (
                          <Button type="button" variant="outline" size="icon" className={actionSize}
                            onClick={() => setIsPlaylistEditMode(false)}
                            aria-label={t("playlist.save_order")} title={t("playlist.save_order")}>
                            <CheckLine size={17} />
                          </Button>
                        ) : playlistMenu}
                      </div>
                      {currentTracks.length > 0 && (
                        <TrackSearchField {...searchProps} persistent className="!h-9 w-full [&_input]:text-[16px]" />
                      )}
                    </div>
                  ) : (
                    <div className="@container">
                      <div className="flex flex-wrap items-center gap-2 max-md:justify-center">
                        {playAllButton}
                        {shuffleButton}
                        {allTracks.length > 0 && (
                          <>
                            <TrackSearchField {...searchProps} persistent className="!h-8 w-[220px] max-w-full" />
                            {queueButton}
                            {renderTrackOptions()}
                          </>
                        )}
                        {playlistMenu}
                      </div>
                    </div>
                  )}
                />
              </div>

              <div
                ref={isMobile ? undefined : scrollRef}
                tabIndex={isMobile ? undefined : 0}
                data-no-window-drag
                className={`relative isolate ${
                  isMobile
                    ? `min-w-0 w-full flex-none rounded-[14px] px-[8px] pt-[16px] ${currentTracks.length > 0 && !isLikesMode ? "bg-black/[0.03] dark:bg-white/[0.04] backdrop-blur-xl" : "bg-transparent"}`
                    : `lane-vertical-scroll lane-vertical-scroll--hover min-w-0 w-full flex-1 h-full min-h-0 overflow-y-auto overflow-x-hidden rounded-t-[14px] overscroll-none ${showTrackGrid ? "" : "px-[8px] pt-[8px]"} ${currentTracks.length > 0 ? "bg-black/[0.03] dark:bg-white/[0.04] backdrop-blur-xl" : "bg-transparent"}`
                }`}
                style={{
                  overflowAnchor: isMobile ? undefined : "none",
                  paddingTop: showTrackGrid ? GRID_TOP_PADDING : undefined,
                  paddingBottom:
                    isMobile
                      ? `calc(var(--lane-dock-h, 120px) + ${selectionToolbar ? 104 : 48}px)`
                      : selectionToolbar ? 80 : 24,
                }}
              >
              {isMobile && isLikesMode && currentTracks.length > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-[14px] bg-black/[0.03] dark:bg-white/[0.04] backdrop-blur-xl"
                  style={{ bottom: "calc(var(--lane-dock-h, 120px) + 48px)" }}
                />
              )}
              <div className="relative z-[1]">
                {showTrackTags && (
                 <TrackTagFilters activeTag={activeTag} counts={counts} setActiveTag={setActiveTag} />
               )}
               {showListHeading && (
                <div
                  className="grid h-[38px] items-center px-[8px] text-[12px] text-text-tertiary md:grid-cols-[minmax(0,1fr)_minmax(120px,30%)_140px_76px]"
                  style={{ fontFamily: "var(--font-inter), sans-serif" }}
                >
                  <span className="min-w-0 pl-[72px]">{t("playlist.col_title") || "Title"}</span>
                  <span className="hidden min-w-0 pl-[16px] md:block">{t("playlist.col_album") || "Album"}</span>
                  <span className="hidden min-w-0 pl-[16px] md:block">{t("playlist.col_date_added") || "Date added"}</span>
                  <span aria-hidden="true" />
                </div>
              )}
              {currentTracks.length === 0 ? (
                <div className="flex min-h-[50vh] flex-col items-center justify-center gap-[12px] text-center">
                  <PlaylistFill size={40} className="text-border-alpha-33" />
                  <div className="flex flex-col gap-[4px]">
                    <p
                      className="m-0 text-[15px] font-[500] text-text-primary"
                      style={{ fontFamily: "var(--font-inter), sans-serif" }}
                    >
                      {t("playlist.empty_title")}
                    </p>
                    <p
                      className="m-0 text-[13px] text-text-tertiary"
                      style={{ fontFamily: "var(--font-inter), sans-serif" }}
                    >
                      {t("playlist.empty_subtitle")}
                    </p>
                  </div>
                </div>
              ) : search.matches && search.matches.length === 0 ? (
                <TrackSearchEmpty query={search.activeQuery} onClear={() => search.setQuery("")} />
               ) : showTrackGrid ? (
                 <div
                   className={`relative ${viewAnimating ? "lane-playlist-view-enter" : ""}`}
                   onAnimationEnd={event => {
                     if (event.target === event.currentTarget) setViewAnimating(false);
                   }}
                   style={{ height: rowVirtualizer.getTotalSize() + 8 }}
                 >
                   {rowVirtualizer.getVirtualItems().map((row) => {
                     const firstIndex = row.index * gridColumns;
                     return (
                       <div
                         key={row.key}
                         className="absolute inset-x-0 top-0 grid items-start"
                         style={{
                           gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`,
                           columnGap: GRID_COLUMN_GAP,
                           transform: `translateY(${row.start - GRID_TOP_PADDING}px)`,
                         }}
                       >
                         {visibleTracks.slice(firstIndex, firstIndex + gridColumns).map(({ track, index }, column) => {
                           const viewIndex = firstIndex + column;
                           return (
                             <div key={track.playlistItemId ?? `${track.id}-${index}`} data-track-view-index={viewIndex} className="w-full min-w-0 max-w-[var(--lane-playlist-cover-size)] justify-self-center">
                               <TrackGridCard
                                 virtualized
                                 track={track}
                                 rowNumber={isLikesMode ? undefined : index + 1}
                                 coverFallback={viewData.coverUrl}
                                 isCurrent={currentTrackId === track.id}
                                 playlistId={isLikesMode ? undefined : (decodedId ?? undefined)}
                                 playlistTitle={viewData.title}
                                 showLikeButton={!isLikesMode}
                                 selection={selecting ? {
                                   checked: selectedIds.has(track.playlistItemId ?? track.id),
                                   onChange: (checked) => setSelectionRange(viewIndex, viewIndex, checked),
                                 } : undefined}
                                 onPlay={handlePlayTile}
                               />
                             </div>
                           );
                         })}
                       </div>
                     );
                   })}
                </div>
              ) : (
              <div
                ref={trackListContainerRef}
                onTouchStartCapture={() => { selectionOpenedByHold.current = false; }}
                onClickCapture={(event) => {
                  if (!selectionOpenedByHold.current || event.detail === 0) return;
                  selectionOpenedByHold.current = false;
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onPointerMove={selecting ? moveSelection : undefined}
                onPointerUp={selecting ? endSelectionDrag : undefined}
                onPointerCancel={selecting ? endSelectionDrag : undefined}
                onLostPointerCapture={selecting ? endSelectionDrag : undefined}
                 className={`relative ${viewAnimating ? "lane-playlist-view-enter" : ""}`}
                 onAnimationEnd={event => {
                   if (event.target === event.currentTarget) setViewAnimating(false);
                 }}
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                }}
              >
                {isDragging && dropIndex !== null && (
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: LIST_ROW_HEIGHT,
                      transform: `translateY(${dropIndex * LIST_ROW_HEIGHT}px)`,
                      transition: "transform 180ms cubic-bezier(0.2, 0, 0, 1)",
                      pointerEvents: "none",
                      zIndex: 0,
                    }}
                    className="px-0 py-[2px]"
                  >
                    <ReorderDropPlaceholder />
                  </div>
                )}

                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const entry = visibleTracks[virtualRow.index];
                  if (!entry) return null;
                  // original position; equals the row index whenever not filtering
                  const { track, index } = entry;

                  if (selecting) {
                    const row = virtualRow.index;
                    const checked = selectedIds.has(track.playlistItemId ?? track.id);
                    const disabled = Boolean(track.onlyOnDevice);
                    return (
                      <button
                        key={virtualRow.key}
                        type="button"
                        disabled={disabled}
                         aria-pressed={checked}
                         data-selection-index={row}
                         data-track-view-index={row}
                        className="absolute left-0 top-0 flex w-full items-center gap-3 rounded-xl border-0 bg-transparent px-1 text-left text-text-primary hover:bg-border-alpha-14 disabled:opacity-45"
                        style={{ height: virtualRow.size, transform: `translateY(${virtualRow.start - listScrollMargin}px)` }}
                        onClick={(event) => {
                          if (event.detail !== 0 && (event.target as Element).closest("[data-selection-handle]")) return;
                          setSelectionRange(row, row, !checked);
                        }}
                      >
                        <span
                          data-selection-handle
                          className="grid h-full w-11 shrink-0 touch-none place-items-center"
                          onPointerDown={(event) => {
                            if (disabled || !event.isPrimary || event.button !== 0) return;
                            event.currentTarget.setPointerCapture(event.pointerId);
                            selectionDrag.current = { pointerId: event.pointerId, index: row, checked: !checked };
                            setSelectionRange(row, row, !checked);
                          }}
                        >
                          <span aria-hidden="true" className={`grid size-5 place-items-center rounded-md border ${checked ? "border-text-primary bg-text-primary text-bg-primary" : "border-text-tertiary"}`}>
                            {checked && <CheckLine size={15} />}
                          </span>
                         </span>
                         {!isLikesMode && <span className="shrink-0 tabular-nums text-text-tertiary">{index + 1}</span>}
                         <span className="relative size-10 shrink-0 overflow-hidden rounded-md bg-bg-elevated">
                          <CoverImage src={track.coverUrl || viewData.coverUrl} alt="" fill sizes="40px" placeholder="empty" className="object-cover" />
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[14px]">{track.title}</span>
                          <span className="truncate text-[13px] text-text-secondary">{track.artists}</span>
                        </span>
                      </button>
                    );
                  }

                  const isThisDragged = isDragging && index === dragIndex;

                  let shiftY = 0;
                  if (isDragging && dragIndex !== null && dropIndex !== null && index !== dragIndex) {
                    if (dragIndex < dropIndex) {
                      if (index > dragIndex && index <= dropIndex) shiftY = -LIST_ROW_HEIGHT;
                    } else if (dragIndex > dropIndex) {
                      if (index >= dropIndex && index < dragIndex) shiftY = LIST_ROW_HEIGHT;
                    }
                  }

                  // reordering a filtered view would be ambiguous, so it waits for the full list
                  const canReorder = Boolean(
                    !isLikesMode &&
                      decodedId &&
                      track.playlistItemId &&
                      !isLocalPlaylistItemId(track.playlistItemId) &&
                      !isFiltering,
                  );

                  return (
                     <TrackItem
                      viewIndex={virtualRow.index}
                      rowNumber={isLikesMode ? undefined : index + 1}
                      key={
                        track.playlistItemId ?? `${track.id}-${index}`
                      }
                      track={track}
                      isCurrent={currentTrackId === track.id}
                      playlistId={isLikesMode ? undefined : (decodedId ?? undefined)}
                      playlistTitle={viewData.title}
                      playbackContext={decodedId ? `playlist:${decodedId}` : viewData.title}
                      showLikedDate={isLikesMode}
                      showLikedDateInMenu={isLikesMode && isMobile}
                      playlistCoverUrl={viewData.coverUrl}
                      allTracks={playableTracks}
                      onSelectTrack={isMobile && !isPlaylistEditMode && !track.onlyOnDevice ? startSelectingTrack : undefined}
                      showReorderHandle={canReorder && isPlaylistEditMode}
                      hideMenuTrigger={isPlaylistEditMode}
                      highlight={search.activeQuery || undefined}
                      onGrabStart={
                        canReorder && isPlaylistEditMode && !isDragging
                          ? (e) => handleCardGrab(index, track, e)
                          : undefined
                      }
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start - listScrollMargin + shiftY}px)`,
                        transition: isDragging
                          ? "transform 180ms cubic-bezier(0.2, 0, 0, 1)"
                          : undefined,
                        opacity: isThisDragged ? 0 : 1,
                        zIndex: 1,
                      }}
                    />
                  );
                })}
              </div>
              )}

              {isDragging && draggedItem && (
                <FloatingDragCard
                  x={pointerPos.x}
                  y={pointerPos.y}
                  offsetX={grabOffset.x}
                  offsetY={grabOffset.y}
                  width={itemWidth}
                >
                  <SongCardWithMenu
                    id={draggedItem.id}
                    title={draggedItem.title}
                    artists={draggedItem.artists}
                    artistId={draggedItem.artistId}
                    artistList={draggedItem.artistList}
                    coverUrl={draggedItem.coverUrl || viewData.coverUrl}
                    playlistId={isLikesMode ? undefined : (decodedId ?? undefined)}
                    playlistItemId={draggedItem.playlistItemId}
                    playlistTitle={viewData.title}
                    duration={
                      draggedItem.durationMs
                        ? `${Math.floor(draggedItem.durationMs / 60000)}:${String(
                            Math.floor((draggedItem.durationMs % 60000) / 1000),
                          ).padStart(2, "0")}`
                        : undefined
                    }
                    durationMs={draggedItem.durationMs}
                    explicit={draggedItem.explicit}
                    className="bg-transparent"
                  />
                </FloatingDragCard>
              )}
              </div>
              </div>
              </div>
            </div>
        )}

        {!isReady && <div className="col-start-1 row-start-1 h-full overflow-hidden"><TrackListPageSkeleton library grid={trackView === "grid"} /></div>}
      </div>
      {selectionToolbar}
    </div>
  );
}

export default function LibraryPlaylistPage() {
  return (
    <Suspense fallback={<TrackListPageSkeleton library />}>
      <LibraryPlaylistContent />
    </Suspense>
  );
}
