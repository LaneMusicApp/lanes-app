import { isPlayerDismissDrag, shouldDismissPlayer } from "@/features/player/ui/playerDismissGesture";
import { artistHref } from "@/shared/media/artistIdentity";
import { useAuthStore } from "@/features/auth/store/authStore";
import { startConnect, stopConnect } from "@/features/connect/connectService";
import { onAndroidBack } from "@/shared/platform/androidBack";
import { useIsMobile } from "@/shared/hooks/useIsMobile";
import MobileNav from "./MobileNav";
import { useNativeMediaSync } from "@/features/player/hooks/useNativeMediaSync";
import MobileMiniPlayer from "@/features/player/ui/MobileMiniPlayer";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion, useMotionValue, useTransform, animate } from "framer-motion";
import {
  SearchLine,
  CloseCircleFill,
  GridFill,
  Music2Fill,
  User2Fill,
  AlbumFill,
  PlaylistFill,
  BookmarksFill,
  YoutubeFill,
} from "@mingcute/react";
import Sidebar from "./Sidebar";
import WindowControls from "./WindowControls";
import PageTransition from "./PageTransition";
import RightDrawer from "./RightDrawer";
import { useGlobalShortcuts, type RightPanelTab } from "../hooks/useGlobalShortcuts";
import { useDisableButtonFocus } from "../hooks/useDisableButtonFocus";
import { useWindowState } from "../hooks/useWindowState";
import {
  useSearchTracks,
  useSearchAll,
  useSearchArtists,
  useSearchAlbums,
  useSearchPlaylists,
  useLibrarySearch,
  useSearchYoutube,
} from "@/features/search/hooks";
import { mediaUrl, toClientTrack, toMaxQualityAvatarUrl } from "@/shared/api";
import { getAuthSession } from "@/shared/api/auth-session";
import UserAvatar from "@/shared/ui/UserAvatar";
import { soundCloudLabel, usePageSearch } from "@/features/search/hooks/usePageSearch";
import { FaSoundcloud } from "react-icons/fa";
import {
  FullscreenPlayer,
  playerEngine,
  MiniPlayer,
  usePlayerStore,
} from "@/features/player";
import SearchResultsList from "@/features/search/ui/SearchResultsList";
import { SearchHistoryList, useSearchHistoryStore } from "@/features/search";
import { useTranslation } from "@/languages";
import { useTheme } from "next-themes";
import {
  AddToPlaylistModal,
  DownloadTrackModal,
  AddToLibraryModal,
  RemoveFromPlaylistModal,
  RemoveFromLibraryModal,
  ImportLikesModal,
  ImportReviewModal,
  CreatePlaylistModal,
  useModalStore,
} from "@/features/library";
import { SettingsModal, useCustomizationStore, getBlockStyle } from "@/features/settings";
import { UpdateModal, UpdateToastBridge } from "@/features/updater";
import ArtistSheet from "@/features/artist/ui/ArtistSheet";
import { YoutubeSignInNotice } from "@/features/youtube-auth";


interface AppFrameProps {
  children: React.ReactNode;
}

const RIGHT_DRAWER_WIDTH = 440;
const SIDEBAR_WIDTH = 58;
const EXPANDED_SIDEBAR_WIDTH = 200;
const SIDEBAR_MODE_KEY = "lane_sidebar_expanded";
const SHELL_EDGE_GAP = 12;
const SEARCH_QUERY_CACHE_TTL_MS = 60_000;
const LEGACY_LAYOUT_STORAGE_KEYS = [
  "liner_right_sidebar",
  "liner_sidebar_position",
  "liner_sidebar_width",
  "liner_queue_popup_open",
] as const;

export default function AppFrame({ children }: AppFrameProps) {
  const location = useLocation();
  const { pathname, search } = location;
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { isEdgeToEdge } = useWindowState();
  const isMobile = useIsMobile();

  const searchOpen = useModalStore((state) => state.searchOpen);
  const openSearch = useModalStore((state) => state.openSearch);
  const closeSearch = useModalStore((state) => state.closeSearch);
  const toggleSearch = useModalStore((state) => state.toggleSearch);
  const openSettings = useModalStore((state) => state.openSettings);
  const settingsOpen = useModalStore(state => state.settingsOpen);
  const closeSettings = useModalStore(state => state.closeSettings);

  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarExpanded, setSidebarExpanded] = useState(() => localStorage.getItem(SIDEBAR_MODE_KEY) === "true");
  const sidebarWidth = sidebarExpanded ? EXPANDED_SIDEBAR_WIDTH : SIDEBAR_WIDTH;
  const hasSidebarBleed = !isMobile && sidebarExpanded && pathname === "/";
  const hasMacWindowControls = window.linerElectron?.platform === "darwin";
  const toggleSidebar = useCallback(() => setSidebarExpanded((expanded) => !expanded), []);
  useEffect(() => {
    localStorage.setItem(SIDEBAR_MODE_KEY, String(sidebarExpanded));
  }, [sidebarExpanded]);
  const [queuePopupOpen, setQueuePopupOpen] = useState(false);
  const [rightDrawerTab, setRightDrawerTabState] = useState<RightPanelTab>(() => {
    if (typeof window === "undefined") return "queue";
    const saved = window.localStorage.getItem("liner_right_drawer_tab");
    return saved === "queue" || saved === "lyrics" ? saved : "queue";
  });
  const fullscreenPlayerOpen = usePlayerStore((state) => state.fullscreen);
  const setFullscreenPlayerOpen = usePlayerStore((state) => state.setFullscreen);
  const [fullscreenEffectsReady, setFullscreenEffectsReady] = useState(false);

  useEffect(() => {
    if (pathname === "/settings" && !isMobile) {
      openSettings();
      navigate("/", { replace: true });
    }
  }, [pathname, openSettings, navigate, isMobile]);

  useEffect(() => {
    for (const key of LEGACY_LAYOUT_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  }, []);

  useEffect(() => {
    if (isMobile && settingsOpen) {
      closeSettings();
      navigate("/settings");
    }
  }, [isMobile, settingsOpen, closeSettings, navigate]);

  const handleQueuePopupToggle = useCallback((open: boolean) => {
    setQueuePopupOpen(open);
  }, []);

  const handleQueuePopupToggleRequest = useCallback(() => {
    setQueuePopupOpen((current) => !current);
  }, []);

  const shouldShowMiniPlayer = useSyncExternalStore(
    playerEngine.subscribe,
    () => {
      const state = playerEngine.getSnapshot();
      return state.currentTrack !== null && state.status !== "idle";
    },
    () => false,
  );

  const showMobileMiniPlayer = shouldShowMiniPlayer && !location.pathname.startsWith("/settings");

  const hasCurrentTrack = useSyncExternalStore(
    playerEngine.subscribe,
    () => playerEngine.getSnapshot().currentTrack !== null,
    () => false,
  );

  const appFrameRef = useRef<HTMLDivElement>(null);
  const queueDrawerRef = useRef<HTMLDivElement>(null);
  const searchPopupRef = useRef<HTMLDivElement>(null);
  const mainScrollRef = useRef<HTMLDivElement>(null);
  const prevLocationRef = useRef(pathname + search);

  useLayoutEffect(() => {
    if (pathname === "/user") closeSettings();
  }, [pathname, location.key, closeSettings]);

  useEffect(() => {
    if (prevLocationRef.current !== pathname + search) {
      prevLocationRef.current = pathname + search;
      if (searchOpen && searchQuery.trim().length === 0) {
        closeSearch();
      }
    }
  }, [pathname, search, searchOpen, searchQuery, closeSearch]);

  useLayoutEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
      const innerScrollables = mainScrollRef.current.querySelectorAll(".overflow-y-auto");
      innerScrollables.forEach((el) => {
        el.scrollTop = 0;
      });
    }
  }, [pathname, search]);

  const updateSearchMask = useCallback(() => {
    const el = searchScrollRef.current;
    if (!el) return;
    const { scrollTop, clientHeight, scrollHeight } = el;
    const showTop = scrollTop > 1;
    const showBottom = scrollTop + clientHeight < scrollHeight - 1;

    let stops = "";
    if (showTop) stops += "transparent 0%, black 7%, ";
    else stops += "black 0%, black 7%, ";
    if (showBottom) stops += "black 93%, transparent 100%";
    else stops += "black 93%, black 100%";

    setSearchScrollMask(`linear-gradient(to bottom, ${stops})`);
  }, []);

  useEffect(() => {
    if (!searchOpen) {
      const timeoutId = setTimeout(() => {
        setSearchQuery("");
      }, SEARCH_QUERY_CACHE_TTL_MS);
      return () => clearTimeout(timeoutId);
    }
    const id = requestAnimationFrame(updateSearchMask);
    requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [searchOpen, updateSearchMask]);

  const miniPlayerContainerRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const searchScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  type SearchFilterKey = "all" | "user" | "library" | "tracks" | "youtube" | "soundcloud" | "artists" | "albums" | "playlists";
  const filterKeys: SearchFilterKey[] = [
    "all",
    "user",
    "library",
    "tracks",
    "youtube",
    "soundcloud",
    "artists",
    "albums",
    "playlists",
  ];
  const filterLabels: Record<SearchFilterKey, string> = {
    all: t("common.all"),
    user: t("search.user_profiles"),
    library: t("search.library"),
    tracks: t("common.songs"),
    youtube: t("search.youtube"),
    soundcloud: soundCloudLabel,
    artists: t("common.artists"),
    albums: t("common.albums"),
    playlists: t("common.playlists"),
  };

  const [activeFilter, setActiveFilter] = useState<SearchFilterKey>("all");
  const effectiveFilter = searchQuery.trimStart().startsWith("@") ? "user" : activeFilter;
  const isUserSearchFilter = effectiveFilter === "user";
  const isAllSearchFilter = effectiveFilter === "all";
  const isTrackSearchFilter = effectiveFilter === "tracks";
  const isYoutubeSearchFilter = effectiveFilter === "youtube";
  const isSoundCloudSearchFilter = effectiveFilter === "soundcloud";
  const isArtistSearchFilter = effectiveFilter === "artists";
  const isAlbumSearchFilter = effectiveFilter === "albums";
  const isPlaylistSearchFilter = effectiveFilter === "playlists";
  const isLibrarySearchFilter = effectiveFilter === "library";
  const profileBackend = getAuthSession()?.authBackend ?? "liner";
  const userSearch = usePageSearch(searchOpen && isUserSearchFilter ? searchQuery : "", "user", profileBackend);
  const soundCloudSearch = usePageSearch(searchOpen && isSoundCloudSearchFilter ? searchQuery : "", "soundcloud");
  const matchedUser = userSearch.items.find(item => item.type === "user");
  const hasSearchQuery = searchQuery.trim().length > 0;
  const isFullscreenRoute = pathname === "/player";
  const isFullscreenPlayer = isFullscreenRoute || fullscreenPlayerOpen;
  const shellChildrenRef = useRef<React.ReactNode>(null);
  if (!isFullscreenRoute) {
    shellChildrenRef.current = children;
  }
  const isRightDrawerOpen =
    queuePopupOpen && !searchOpen && (!isFullscreenPlayer || isMobile);

  const openFullscreenPlayer = useCallback(() => {
    setFullscreenPlayerOpen(true);
  }, []);

  const closeFullscreenPlayer = useCallback(() => {
    setFullscreenPlayerOpen(false);
  }, []);

  const handleCloseFullscreen = useCallback(() => {
    if (fullscreenPlayerOpen) {
      setFullscreenPlayerOpen(false);
    } else if (isFullscreenRoute) {
      navigate("/", { replace: true });
    }
  }, [fullscreenPlayerOpen, isFullscreenRoute, navigate]);

  useEffect(() => {
    if (isFullscreenPlayer && !hasCurrentTrack) {
      handleCloseFullscreen();
    }
  }, [isFullscreenPlayer, hasCurrentTrack, handleCloseFullscreen]);

  const setRightDrawerTab = useCallback((tab: RightPanelTab) => {
    setRightDrawerTabState(tab);
    if (tab !== "comments") localStorage.setItem("liner_right_drawer_tab", tab);
  }, []);

  const openRightPanel = useCallback(
    (tab: RightPanelTab) => {
      setRightDrawerTab(tab);
      setQueuePopupOpen(true);
    },
    [setRightDrawerTab],
  );
  const closeRightPanel = useCallback(() => setQueuePopupOpen(false), []);

  const isBackNavigableRoute =
    pathname === "/artist" ||
    pathname === "/library/playlist" ||
    pathname === "/collection";
  const handleEscapeFallback = useCallback(() => {
    if (queuePopupOpen || searchOpen || isFullscreenPlayer) return false;
    if (!isBackNavigableRoute) return false;
    if (window.history.length > 1) navigate(-1);
    else navigate("/library");
    return true;
  }, [isBackNavigableRoute, queuePopupOpen, searchOpen, isFullscreenPlayer, navigate]);

  useDisableButtonFocus();

  useGlobalShortcuts({
    searchOpen,
    openSearch: () => {
      if (searchOpen) searchInputRef.current?.focus();
      else openSearch();
    },
    closeSearch,
    rightPanelOpen: queuePopupOpen,
    rightPanelTab: rightDrawerTab,
    openRightPanel,
    closeRightPanel,
    fullscreenOpen: isFullscreenPlayer,
    openFullscreen: openFullscreenPlayer,
    closeFullscreen: handleCloseFullscreen,
    onEscapeFallback: handleEscapeFallback,
  });
  const [searchScrollMask, setSearchScrollMask] = useState(
    "linear-gradient(to bottom, black 0%, black 100%)",
  );
  const addHistoryItem = useSearchHistoryStore((state) => state.addItem);
  const historyItems = useSearchHistoryStore((state) => state.items);
  const {
    items: allResults,
    loading: allLoading,
    hasLoaded: allHasLoaded,
    runNow: runAllSearchNow,
    partialWarning,
  } = useSearchAll(searchQuery, {
    enabled: searchOpen && isAllSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    tracks: trackResults,
    loading: trackLoading,
    hasLoaded: trackHasLoaded,
    runNow: runTrackSearchNow,
  } = useSearchTracks(searchQuery, {
    enabled: searchOpen && isTrackSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    artists: artistResults,
    loading: artistLoading,
    hasLoaded: artistHasLoaded,
    runNow: runArtistSearchNow,
  } = useSearchArtists(searchQuery, {
    enabled: searchOpen && isArtistSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    albums: albumResults,
    loading: albumLoading,
    hasLoaded: albumHasLoaded,
    runNow: runAlbumSearchNow,
  } = useSearchAlbums(searchQuery, {
    enabled: searchOpen && isAlbumSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    playlists: playlistResults,
    loading: playlistLoading,
    hasLoaded: playlistHasLoaded,
    runNow: runPlaylistSearchNow,
  } = useSearchPlaylists(searchQuery, {
    enabled: searchOpen && isPlaylistSearchFilter,
    limit: 20,
    debounceMs: 320,
  });
  const { results: youtubeResults, loading: youtubeLoading, hasLoaded: youtubeHasLoaded, runNow: runYoutubeSearchNow } = useSearchYoutube(searchQuery, {
    enabled: searchOpen && isYoutubeSearchFilter,
    debounceMs: 320,
  });

  const libraryResults = useLibrarySearch(
    searchQuery,
    searchOpen && (isAllSearchFilter || isLibrarySearchFilter),
  );

  const catalogResults = useMemo(() => {
    if (isLibrarySearchFilter) return [];
    if (isSoundCloudSearchFilter) return soundCloudSearch.items.flatMap(item =>
      item.type === "track" ? [{ ...toClientTrack(item), _type: "track" }] : []);
    // the YouTube tab mixes songs, videos, artists, albums and playlists just
    // like "All": the same mapping keeps every kind of result shaped the same
    if (isAllSearchFilter || isYoutubeSearchFilter) {
      return ((isAllSearchFilter ? allResults : youtubeResults) as any[]).map((item: any) => {
        const coverUrl = item.cover
          ? mediaUrl(item.cover.url)
          : (item.coverUrl ?? "");
        if (item.type === "track") {
          const clientTrack = toClientTrack(item);
          return {
            ...clientTrack,
            ...item,
            _type: "track",
            coverUrl: clientTrack.coverUrl || coverUrl,
            artists: clientTrack.artists,
            artistId: clientTrack.artistId,
            artistList: clientTrack.artistList,
          };
        }
        if (item.type === "artist") {
          return {
            ...item,
            _type: "artist",
            title: item.name,
            coverUrl: toMaxQualityAvatarUrl(coverUrl),
            artists: "",
          };
        }
        if (item.type === "album") {
          return {
            ...item,
            _type: "album",
            coverUrl,
            artists: Array.isArray(item.artists)
              ? item.artists.map((a: any) => a.name).join(", ")
              : (item.artists ?? ""),
            artistId: item.artists?.[0]?.id,
            artistList: Array.isArray(item.artists)
              ? item.artists.map((a: any) => ({ id: a.id, name: a.name }))
              : undefined,
          };
        }
        return {
          ...item,
          _type: item.type,
          coverUrl,
          artists: item.author ?? item.artists ?? "",
          artistId: item.artists?.[0]?.id,
          artistList: Array.isArray(item.artists)
            ? item.artists.map((a: any) => ({ id: a.id, name: a.name }))
            : undefined,
        };
      });
    }
    if (isTrackSearchFilter)
      return trackResults.map((t: any) => {
        const clientTrack = toClientTrack(t);
        return {
          ...clientTrack,
          ...t,
          _type: "track",
          coverUrl:
            clientTrack.coverUrl ||
            (t.cover ? mediaUrl(t.cover.url) : (t.coverUrl ?? "")),
          artists: clientTrack.artists,
          artistId: clientTrack.artistId,
          artistList: clientTrack.artistList,
        };
      });
    if (isArtistSearchFilter)
      return artistResults.map((a: any) => ({
        ...a,
        _type: "artist",
        title: a.name,
        coverUrl: toMaxQualityAvatarUrl(a.cover ? mediaUrl(a.cover.url) : (a.coverUrl ?? "")),
      }));
    if (isAlbumSearchFilter)
      return albumResults.map((a: any) => ({
        ...a,
        _type: "album",
        coverUrl: a.cover ? mediaUrl(a.cover.url) : (a.coverUrl ?? ""),
        artists: Array.isArray(a.artists)
          ? a.artists.map((ar: any) => ar.name).join(", ")
          : (a.artists ?? ""),
        artistId: a.artists?.[0]?.id,
        artistList: Array.isArray(a.artists)
          ? a.artists.map((ar: any) => ({ id: ar.id, name: ar.name }))
          : undefined,
      }));
    if (isPlaylistSearchFilter)
      return playlistResults.map((p: any) => ({
        ...p,
        _type: "playlist",
        coverUrl: p.cover ? mediaUrl(p.cover.url) : (p.coverUrl ?? ""),
      }));
    return [];
  }, [
    isLibrarySearchFilter,
    isAllSearchFilter,
    isTrackSearchFilter,
    isYoutubeSearchFilter,
    isArtistSearchFilter,
    isAlbumSearchFilter,
    isPlaylistSearchFilter,
    allResults,
    trackResults,
    artistResults,
    albumResults,
    playlistResults,
    youtubeResults,
    isSoundCloudSearchFilter,
    soundCloudSearch.items,
  ]);

  // results come in sections ("In your library", "Songs", "Playlists"…) with
  // a heading each, so a playlist doesn't look like one more song
  const searchResults = useMemo(() => {
    const sectionTitles: Record<string, string> = {
      track: t("search.section.tracks"),
      artist: t("search.section.artists"),
      album: t("search.section.albums"),
      playlist: t("search.section.playlists"),
    };
    const grouped = (items: any[], keyPrefix: string) => {
      const order: string[] = [];
      const byType = new Map<string, any[]>();
      for (const item of items) {
        const type = item._type ?? "track";
        if (!byType.has(type)) {
          byType.set(type, []);
          order.push(type);
        }
        byType.get(type)!.push(item);
      }
      return order.flatMap((type) => [
        { _type: "header", id: `${keyPrefix}header:${type}`, title: sectionTitles[type] ?? type },
        ...byType.get(type)!,
      ]);
    };
    if (isLibrarySearchFilter) return grouped(libraryResults, "lib:");
    // mixed YouTube results get the same section headings as "All", so a
    // playlist or an album doesn't look like one more song
    if (isYoutubeSearchFilter) return grouped(catalogResults, "yt:");
    if (!isAllSearchFilter) return catalogResults;
    const fromLibrary = libraryResults.slice(0, 5);
    const libraryIds = new Set(fromLibrary.map((it) => `${it._type}:${it.id}`));
    const catalog = catalogResults.filter((it: any) => !libraryIds.has(`${it._type}:${it.id}`));
    return [
      ...(fromLibrary.length
        ? [
            { _type: "header", id: "header:library", title: t("search.section.library") },
            ...fromLibrary,
          ]
        : []),
      ...grouped(catalog, ""),
    ];
  }, [isAllSearchFilter, isLibrarySearchFilter, isYoutubeSearchFilter, libraryResults, catalogResults, t]);

  const searchLoading = isSoundCloudSearchFilter ? soundCloudSearch.loading : isUserSearchFilter ? userSearch.loading : isLibrarySearchFilter
    ? false
    : isAllSearchFilter
    ? allLoading
    : isTrackSearchFilter
      ? trackLoading
        : isYoutubeSearchFilter
          ? youtubeLoading
      : isArtistSearchFilter
        ? artistLoading
        : isAlbumSearchFilter
          ? albumLoading
          : playlistLoading;

  const searchHasLoaded = isSoundCloudSearchFilter ? !soundCloudSearch.loading : isUserSearchFilter ? !userSearch.loading : isLibrarySearchFilter
    ? true
    : isAllSearchFilter
    ? allHasLoaded
    : isTrackSearchFilter
      ? trackHasLoaded
        : isYoutubeSearchFilter
          ? youtubeHasLoaded
      : isArtistSearchFilter
        ? artistHasLoaded
        : isAlbumSearchFilter
          ? albumHasLoaded
          : playlistHasLoaded;

  const isSearchEmpty =
    searchQuery.trim().length >= (isUserSearchFilter ? 1 : 2) &&
    !searchLoading &&
    searchHasLoaded &&
    (isUserSearchFilter ? !matchedUser : searchResults.length === 0);

  const runSearchNow = () => {
    if (isUserSearchFilter) { void userSearch.runNow(); return; }
    if (isSoundCloudSearchFilter) { void soundCloudSearch.runNow(); return; }
    if (isLibrarySearchFilter) return;
    if (isAllSearchFilter) {
      runAllSearchNow();
      return;
    }
    if (isTrackSearchFilter) runTrackSearchNow();
    if (isYoutubeSearchFilter) runYoutubeSearchNow();
    if (isArtistSearchFilter) runArtistSearchNow();
    if (isAlbumSearchFilter) runAlbumSearchNow();
    if (isPlaylistSearchFilter) runPlaylistSearchNow();
  };

  useEffect(() => {
    if (isFullscreenPlayer) {
      setQueuePopupOpen(false);
      closeSearch();
    }
  }, [isFullscreenPlayer, closeSearch]);

  useEffect(() => {
    const onGlobalPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (
        target instanceof Element &&
        (target.closest("[data-dialog-container]") ||
          target.closest("[data-dialog-backdrop]") ||
          target.closest("[data-dropdown-menu]"))
      ) {
        return;
      }
      if (searchOpen) {
        if (searchPopupRef.current?.contains(target)) {
          return;
        }
        if (sidebarRef.current?.contains(target)) {
          return;
        }
        closeSearch();
      }
      if (queuePopupOpen) {
        if (queueDrawerRef.current?.contains(target)) {
          return;
        }
        if (miniPlayerContainerRef.current?.contains(target)) {
          return;
        }
        if (sidebarRef.current?.contains(target)) {
          return;
        }
        if (
          event.clientY <= 32 ||
          (target instanceof Element && target.closest("[data-window-drag]"))
        ) {
          return;
        }
        if (queuePopupOpen) {
          handleQueuePopupToggle(false);
        }
      }
    };

    document.addEventListener("mousedown", onGlobalPointerDown, true);
    return () => {
      document.removeEventListener("mousedown", onGlobalPointerDown, true);
    };
  }, [searchOpen, queuePopupOpen, handleQueuePopupToggle]);

  const handleSearchToggle = useCallback(() => {
    if (isMobile) { navigate("/search"); return; }
    toggleSearch();
  }, [toggleSearch, isMobile, navigate]);

  // Library shortcuts and keyboard shortcuts also use the dedicated phone page.
  useEffect(() => {
    if (isMobile && searchOpen) {
      closeSearch();
      navigate("/search");
    }
  }, [isMobile, searchOpen, closeSearch, navigate]);

  const handlePlayFromSearch = useCallback(
    (track: any) => {
      playerEngine.primeUserGesture();
      if (!track) {
        return;
      }
      const durationMs = track.durationMs ?? track.duration_ms;
      const durationStr = durationMs
        ? `${Math.floor(durationMs / 60000)}:${Math.floor(
            (durationMs % 60000) / 1000,
          )
            .toString()
            .padStart(2, "0")}`
        : "";
      addHistoryItem({
        id: track.id,
        type: "track",
        title: track.title,
        subtitle: track.artists,
        coverUrl: track.coverUrl,
        explicit: track.explicit,
        duration: durationStr,
        durationMs,
        // the list a library song came with is not worth keeping in history
        itemData: Array.isArray(track._queue) ? { ...track, _queue: undefined } : track,
      });
      if (Array.isArray(track._queue) && track._queue.length > 0) {
        // a song from the library plays on through the list it lives in
        const { _queue: queue, _context: context, _fromLibrary: _lib, _type: _kind, ...plain } = track;
        void playerEngine.playTrack(plain, queue, context ?? null, plain.coverUrl);
        return;
      }
      void playerEngine.playTrack(
        track,
        [track],
        `${track.title} Radio`,
        track.coverUrl,
      );
    },
    [addHistoryItem],
  );

  const handleNavigateItem = useCallback(
    (it: any) => {
      closeSearch();
      if (typeof it._href === "string") {
        addHistoryItem({
          id: it.id,
          type: it._type === "artist" ? "artist" : it._type === "album" ? "album" : "playlist",
          title: it.name || it.title,
          subtitle: it.artists || t("search.library"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(it._href);
        return;
      }
      if (
        it._type === "artist" ||
        it.followers !== undefined ||
        activeFilter === "artists"
      ) {
        addHistoryItem({
          id: it.id,
          type: "artist",
          title: it.name || it.title,
          subtitle: t("common.artists"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(artistHref(it.id, it.name || it.title));
      } else if (
        it._type === "playlist" ||
        it.owner !== undefined ||
        activeFilter === "playlists"
      ) {
        addHistoryItem({
          id: it.id,
          type: "playlist",
          title: it.name || it.title,
          subtitle: it.author || it.owner || t("common.playlists"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(`/collection?type=playlist&id=${encodeURIComponent(it.id)}`);
      } else if (
        it._type === "album" ||
        it.totalTracks !== undefined ||
        it.total_tracks !== undefined ||
        activeFilter === "albums"
      ) {
        addHistoryItem({
          id: it.id,
          type: "album",
          title: it.name || it.title,
          subtitle: it.artists || it.artist || t("common.albums"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(`/collection?type=album&id=${encodeURIComponent(it.id)}`);
      }
    },
    [activeFilter, closeSearch, navigate, addHistoryItem, t],
  );

  const submitSearchQuery = useCallback(
    (queryToSubmit: string) => {
      const trimmed = queryToSubmit.trim();
      if (!trimmed) return;
      addHistoryItem({
        id: `query:${trimmed.toLowerCase()}`,
        type: "query",
        title: trimmed,
      });
    },
    [addHistoryItem],
  );

  const handleSelectHistoryQuery = useCallback(
    (queryText: string) => {
      setSearchQuery(queryText);
      submitSearchQuery(queryText);
      searchInputRef.current?.focus();
    },
    [submitSearchQuery],
  );

  const { resolvedTheme } = useTheme();
  const isDark =
    resolvedTheme
      ? resolvedTheme === "dark"
      : typeof document !== "undefined" &&
        (document.documentElement.getAttribute("data-theme") === "dark" ||
          (!document.documentElement.getAttribute("data-theme") &&
            window.matchMedia?.("(prefers-color-scheme: dark)")?.matches));
  const backgroundImage = useCustomizationStore((s) => s.backgroundImage);
  const backgroundBlur = useCustomizationStore((s) => s.backgroundBlur);
  const backgroundDim = useCustomizationStore((s) => s.backgroundDim);
  const contentViewConfig = useCustomizationStore((s) => s.contentView);

  const hasCustomBg = Boolean(backgroundImage && isDark);

  const mainStyle = useMemo(
    () => getBlockStyle(contentViewConfig, isDark, hasCustomBg),
    [contentViewConfig, isDark, hasCustomBg],
  );



  // phones: the fullscreen player follows the finger down and folds away
  // (it shrinks a little and rounds its corners as it goes)
  const sheetY = useMotionValue(0);
  const sheetScale = useTransform(sheetY, [0, 600], [1, 0.9]);
  const sheetRadius = useTransform(sheetY, [0, 160], [0, 28]);
  const sheetAnimation = useRef<ReturnType<typeof animate> | null>(null);
  const suppressSheetClick = useRef(false);
  const sheetDrag = useRef<{ startX: number; startY: number; lastY: number; lastT: number; velocity: number; active: boolean; pointer: number } | null>(null);
  useLayoutEffect(() => {
    if (!fullscreenPlayerOpen) return;
    sheetAnimation.current?.stop();
    sheetY.set(0);
    sheetDrag.current = null;
    suppressSheetClick.current = false;
    setFullscreenEffectsReady(false);
  }, [fullscreenPlayerOpen, sheetY]);
  useEffect(() => () => sheetAnimation.current?.stop(), []);
  const resetSheetDrag = () => {
    sheetDrag.current = null;
    sheetAnimation.current?.stop();
    sheetAnimation.current = animate(sheetY, 0, { type: "spring", stiffness: 420, damping: 36 });
  };
  const onSheetPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isMobile || !e.isPrimary) return;
    suppressSheetClick.current = false;
    const target = e.target as HTMLElement;
    // Buttons have their own tap handling. Don't measure the artwork/layout
    // or arm the fullscreen drag recognizer for each toolbar press.
    if (target.closest('button, a, [role="button"], braccato-lyrics, [role="slider"], input, textarea, [data-no-sheet-drag]')) return;
    const cover = e.currentTarget.querySelector<HTMLElement>('[data-player-artwork]');
    // The space above the artwork is a grab area, except interactive controls.
    // Lyrics, artwork swipes and playback controls keep their own gestures.
    const coverBox = cover?.getBoundingClientRect();
    const topLimit = coverBox && coverBox.height > 0 ? coverBox.top : e.currentTarget.getBoundingClientRect().top + 64;
    if (e.clientY > topLimit) return;
    sheetAnimation.current?.stop();
    sheetDrag.current = { startX: e.clientX, startY: e.clientY, lastY: e.clientY, lastT: performance.now(), velocity: 0, active: false, pointer: e.pointerId };
  };
  const onSheetPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = sheetDrag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    if (!d.active) {
      if (!isPlayerDismissDrag(e.clientX - d.startX, dy)) return;
      d.active = true;
      suppressSheetClick.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    e.preventDefault(); e.stopPropagation();
    const now = performance.now();
    d.velocity = (e.clientY - d.lastY) / Math.max(1, now - d.lastT);
    d.lastY = e.clientY; d.lastT = now;
    sheetY.set(Math.max(0, dy));
  };
  const onSheetPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = sheetDrag.current;
    sheetDrag.current = null;
    if (!d || d.pointer !== e.pointerId || !d.active) return;
    e.preventDefault(); e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const dy = e.clientY - d.startY;
    const speed = performance.now() - d.lastT < 120 ? d.velocity : 0;
    if (shouldDismissPlayer(dy, speed, window.innerHeight)) {
      // Keep the dragged position until the single outer exit has finished.
      // Resetting it here used to flash the player back and play a second exit.
      closeFullscreenPlayer();
    } else resetSheetDrag();
  };
  useNativeMediaSync();
  // Lane Connect: join the user's other devices when a pairing code is set
  const connectUserId = useAuthStore((s) => s.user?.id ?? null);
  useEffect(() => {
    void startConnect();
  }, [connectUserId]);
  useEffect(() => () => stopConnect(false), []);
  useEffect(() => {
    document.documentElement.classList.toggle("lane-mobile", isMobile);
  }, [isMobile]);
  // height of the phone's bottom dock (mini player + tab bar); pages and
  // overlays pad themselves with it so nothing ends up hidden under the dock
  useEffect(() => {
    const style = document.documentElement.style;
    if (isMobile) style.setProperty("--lane-dock-h", `calc(58px + var(--lane-safe-bottom, 0px) + ${showMobileMiniPlayer ? 62 : 0}px)`);
    else style.removeProperty("--lane-dock-h");
  }, [isMobile, showMobileMiniPlayer]);
  // Android Back closes the topmost overlay before leaving the page
  useEffect(
    () =>
      onAndroidBack(() => {
        const modals = useModalStore.getState();
        if (modals.downloadTrack) {
          modals.closeDownloadTrack();
          return true;
        }
        if (fullscreenPlayerOpen) {
          setFullscreenPlayerOpen(false);
          return true;
        }
        if (searchOpen) {
          closeSearch();
          return true;
        }
        if (modals.settingsOpen) {
          modals.toggleSettings();
          return true;
        }
        return false;
      }),
    [fullscreenPlayerOpen, setFullscreenPlayerOpen, searchOpen, closeSearch],
  );

  return (
    <div
      ref={appFrameRef}
      data-lane-frame
      data-desktop-fullscreen={!isMobile && isFullscreenPlayer ? "true" : undefined}
      data-custom-bg={hasCustomBg ? "true" : undefined}
      className={`relative flex ${isMobile ? "flex-col" : "flex-row"} h-full w-full overflow-hidden ${
        isMobile ? "rounded-none p-0 gap-0" : isEdgeToEdge ? "rounded-none p-0 gap-1.5" : "rounded-5xl p-1.5 gap-1.5"
      } bg-bg-canvas`}
      onScroll={(e) => {
        if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
        if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
      }}
    >
      {hasCustomBg && backgroundImage && (
        <div
          className={`absolute inset-0 z-0 pointer-events-none overflow-hidden ${
            isEdgeToEdge ? "rounded-none" : "rounded-5xl"
          }`}
          aria-hidden="true"
        >
          <img
            src={backgroundImage}
            alt=""
            className="lane-wallpaper w-full h-full object-cover select-none"
            style={{
              filter: backgroundBlur > 0 ? `blur(${backgroundBlur}px)` : undefined,
              transform: backgroundBlur > 0 ? "scale(1.05)" : undefined,
            }}
          />
          {backgroundDim > 0 && (
            <div
              className="absolute inset-0 bg-black"
              style={{ opacity: backgroundDim / 100 }}
            />
          )}
        </div>
      )}

      <aside
        ref={sidebarRef}
        className={`lane-sidebar-width h-full shrink-0 z-[45] relative ${isMobile ? "hidden" : ""}`}
        style={{ width: sidebarWidth }}
      >
        <Sidebar
          searchOpen={searchOpen}
          onSearchToggle={handleSearchToggle}
          isEdgeToEdge={isEdgeToEdge}
          expanded={sidebarExpanded}
          onToggleExpanded={toggleSidebar}
          hasMacWindowControls={hasMacWindowControls}
        />
      </aside>

      <div
        data-sidebar-bleed={hasSidebarBleed ? "" : undefined}
        className={`flex-1 flex flex-col min-w-0 ${isMobile ? "min-h-0" : "h-full gap-1.5"} relative overflow-hidden`}
        style={hasSidebarBleed ? { "--lane-row-bleed": `calc(${sidebarWidth}px + 0.375rem)` } as CSSProperties : undefined}
      >
        <main
          data-lane-content
          data-custom-bg={hasCustomBg ? "true" : undefined}
          className={`flex-1 min-w-0 flex flex-col relative h-full ${
            hasCustomBg ? "" : "bg-bg-primary"
          } rounded-sm ${
            isFullscreenPlayer || isEdgeToEdge
              ? "rounded-tr-none"
              : "rounded-tr-xl"
          } overflow-hidden`}
          style={mainStyle}
        >
          <div
            ref={mainScrollRef}
            className={`h-full min-h-0 ${
              searchOpen || isFullscreenPlayer
                ? "overflow-hidden"
                : "lane-vertical-scroll overflow-y-auto"
            }`}
          >

            {/* phone: pages scroll under the status bar and the bottom dock */}
            <PageTransition>
              {isFullscreenRoute ? shellChildrenRef.current : children}
            </PageTransition>
          </div>

          <AnimatePresence>
            {searchOpen && !isMobile && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="absolute inset-0 bg-black/12 backdrop-blur-[2px] pointer-events-auto z-[30]"
                onClick={() => closeSearch()}
              />
            )}
          </AnimatePresence>

          {(!isFullscreenPlayer || isMobile) && (
            <AnimatePresence initial={false}>
              {isRightDrawerOpen && (
                <motion.aside
                  key="right-drawer"
                  ref={queueDrawerRef}
                  initial={{ x: isMobile ? "100%" : RIGHT_DRAWER_WIDTH }}
                  animate={{ x: 0 }}
                  exit={{ x: isMobile ? "100%" : RIGHT_DRAWER_WIDTH }}
                  transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                  className={`pointer-events-auto absolute inset-y-0 right-0 ${isMobile ? "z-[60]" : "z-[50]"}`}
                  style={{ width: isMobile ? "100%" : RIGHT_DRAWER_WIDTH }}
                >
                  <RightDrawer
                    activeTab={rightDrawerTab}
                    onTabChange={setRightDrawerTab}
                    onClose={closeRightPanel}
                  />
                </motion.aside>
              )}
            </AnimatePresence>
          )}
        </main>

        {shouldShowMiniPlayer && !isMobile && (
          <div
            ref={miniPlayerContainerRef}
            data-lane-mini-player
            // Above the right drawer (z-50) so the player's volume/speed/queue
            // popups, which live in this stacking context, aren't hidden by it.
            className="relative z-[55] mb-1.5 w-full shrink-0"
          >
            {isMobile ? (
              <MobileMiniPlayer />
            ) : (
              <MiniPlayer
                embedded
                isEdgeToEdge={isEdgeToEdge}
                onQueueOpenChange={handleQueuePopupToggle}
                onQueueToggle={handleQueuePopupToggleRequest}
                onFullscreenOpen={openFullscreenPlayer}
              />
            )}
          </div>
        )}
      </div>

      {isMobile && !isRightDrawerOpen && (
        <>
          {/* soft shade behind the status bar icons: no blur, no edge */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-[40]"
            style={{
              height: "calc(var(--lane-safe-top, 0px) + 18px)",
              background: "linear-gradient(to bottom, color-mix(in srgb, var(--bg-canvas, #000) 55%, transparent), transparent)",
            }}
          />
          {/* floating dock: mini player + translucent tab bar over the content */}
          <div data-mobile-dock className="pointer-events-none absolute inset-x-0 bottom-0 z-[55] flex flex-col">
            {showMobileMiniPlayer && (
              <div ref={miniPlayerContainerRef} className="pointer-events-auto w-full">
                <MobileMiniPlayer />
              </div>
            )}
            <div className="pointer-events-auto w-full">
              <MobileNav searchOpen={searchOpen} onSearchToggle={handleSearchToggle} />
            </div>
          </div>
        </>
      )}

      <AnimatePresence initial={false} onExitComplete={() => { sheetY.set(0); setFullscreenEffectsReady(false); }}>
        {fullscreenPlayerOpen ? (
          <motion.div
            key="fullscreen-player-overlay"
            data-theme="dark"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            onAnimationComplete={() => setFullscreenEffectsReady(usePlayerStore.getState().fullscreen)}
            className="dark absolute inset-0 z-[70] overflow-hidden will-change-transform"
          >
            <motion.div
              className="absolute inset-0 overflow-hidden bg-black"
              style={isMobile ? { y: sheetY, scale: sheetScale, borderRadius: sheetRadius, transformOrigin: "50% 0%" } : undefined}
              onPointerDownCapture={onSheetPointerDown}
              onPointerMoveCapture={onSheetPointerMove}
              onPointerUpCapture={onSheetPointerUp}
              onPointerCancel={() => { if (sheetDrag.current) resetSheetDrag(); }}
              onClickCapture={event => {
                if (suppressSheetClick.current) { event.preventDefault(); event.stopPropagation(); suppressSheetClick.current = false; }
              }}
            >
              <FullscreenPlayer
                onClose={closeFullscreenPlayer}
                effectsReady={fullscreenEffectsReady}
              />
            </motion.div>
          </motion.div>
        ) : isFullscreenRoute ? (
          <div data-theme="dark" className="dark absolute inset-0 z-[70] overflow-hidden bg-black">
            {children}
          </div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {searchOpen && !isMobile && (
          <motion.div
            key="search-popup-wrapper"
            ref={searchPopupRef}
            initial={{ opacity: 0, y: -12, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.99 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="absolute right-0 z-[75] flex flex-col items-center pointer-events-none pt-[56px]"
            style={{ left: (isFullscreenPlayer ? 0 : sidebarWidth) + SHELL_EDGE_GAP, right: SHELL_EDGE_GAP, top: 12 }}
          >
            {/* 1. Search Input Island */}
            <div
              className="w-full max-w-[660px] lane-search-box h-[54px] shrink-0 rounded-[12px] pointer-events-auto flex items-center px-[18px] gap-[14px] bg-bg-panel/90 border border-border-primary/40 backdrop-blur-2xl shadow-[0_10px_36px_rgba(0,0,0,0.24)]"
            >
              <span className="shrink-0 flex items-center justify-center text-text-tertiary">
                <AnimatePresence mode="wait" initial={false}>
                  {searchLoading ? (
                    <motion.span
                      key="loader"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ duration: 0.1 }}
                      className="inline-block h-[17px] w-[17px] rounded-full border-[1.5px] border-text-secondary border-t-transparent animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <motion.span
                      key="icon"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ duration: 0.1 }}
                      className="inline-flex text-text-tertiary"
                    >
                      <SearchLine size={19} />
                    </motion.span>
                  )}
                </AnimatePresence>
              </span>

              <input
                ref={searchInputRef}
                type="text"
                placeholder={t("common.search")}
                autoFocus
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitSearchQuery(searchQuery);
                    runSearchNow();
                  }
                }}
                className="w-full flex-1 bg-transparent border-none outline-none text-text-primary text-[16px] placeholder:text-text-tertiary font-[400] tracking-tight"
                style={{
                  fontFamily: "var(--font-inter), sans-serif",
                  lineHeight: "1.2",
                }}
              />

              {/* Right: Appearing clear button */}
              <AnimatePresence>
                {searchQuery.length > 0 && (
                  <motion.button
                    key="clear-btn"
                    initial={{ opacity: 0, scale: 0.85 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={{ duration: 0.12 }}
                    type="button"
                    aria-label={t("common.clear_search")}
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="shrink-0 text-text-tertiary hover:text-text-primary transition-colors border-none bg-transparent p-0 flex items-center justify-center cursor-pointer"
                  >
                    <CloseCircleFill size={18} />
                  </motion.button>
                )}
              </AnimatePresence>
            </div>

            <AnimatePresence mode="wait">
              {hasSearchQuery ? (
                <motion.div
                  key="search-results-island"
                  initial={{ opacity: 0, y: -6, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.99 }}
                  transition={{ duration: 0.1, ease: [0.16, 1, 0.3, 1] }}
                  className="w-full max-w-[660px] lane-search-panel mt-[8px] max-h-[500px] h-[500px] rounded-[14px] pointer-events-auto flex flex-col overflow-hidden bg-bg-panel/90 border border-border-primary/40 backdrop-blur-2xl shadow-[0_14px_40px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex gap-[6px] px-[14px] pt-[12px] pb-[6px] shrink-0 overflow-x-auto">
                    {filterKeys.map((key) => {
                      const label = filterLabels[key];
                      const isActive = effectiveFilter === key;
                      let Icon: React.ComponentType<{ size?: number }> = GridFill;
                      if (key === "tracks") Icon = Music2Fill;
                      else if (key === "youtube") Icon = YoutubeFill;
                      else if (key === "soundcloud") Icon = FaSoundcloud;
                      else if (key === "library") Icon = BookmarksFill;
                      else if (key === "artists" || key === "user") Icon = User2Fill;
                      else if (key === "albums") Icon = AlbumFill;
                      else if (key === "playlists") Icon = PlaylistFill;

                      return (
                        <button
                          key={key}
                          type="button"
                           aria-pressed={isActive}
                           onClick={() => {
                             if (key !== "user" && searchQuery.trimStart().startsWith("@")) {
                               setSearchQuery(searchQuery.trimStart().slice(1));
                             }
                             setActiveFilter(key);
                           }}
                          className={`
                            relative flex items-center gap-[7px] px-[13px] py-[7px] rounded-[10px] text-[13.5px] font-normal transition-colors border-none bg-transparent cursor-pointer select-none shrink-0
                            ${
                              isActive
                                ? "text-text-primary font-medium"
                                : "text-text-secondary"
                            }
                          `}
                          style={{
                            fontFamily: "var(--font-inter), sans-serif",
                            lineHeight: "1.2",
                          }}
                        >
                          {isActive && (
                            <motion.div
                              layoutId="activeFilterPill"
                              className="absolute inset-0 rounded-[10px] bg-border-alpha-14 pointer-events-none z-0"
                              transition={{
                                type: "spring",
                                stiffness: 450,
                                damping: 35,
                              }}
                            />
                          )}
                          <span className="relative z-[1] flex items-center gap-[7px]">
                            <Icon size={15} />
                            <span>{label}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="relative flex-1 min-h-0 overflow-hidden">
                    <AnimatePresence mode="wait">
                       {isUserSearchFilter && matchedUser ? (
                         <motion.div key="search-user" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="px-[14px] pt-2">
                           <button type="button" className="flex w-full min-w-0 items-center gap-3 rounded-xl border-0 bg-transparent p-3 text-left text-text-primary hover:bg-border-alpha-14"
                             onClick={() => {
                               submitSearchQuery(searchQuery);
                               closeSearch();
                               navigate(`/user?${new URLSearchParams({ username: matchedUser.profile.username, backend: matchedUser.backend })}`);
                             }}>
                             <UserAvatar user={matchedUser.profile} size={44} />
                             <span className="min-w-0">
                               <strong className="block truncate">{matchedUser.profile.displayName || matchedUser.profile.username}</strong>
                               <span className="block truncate text-text-secondary">@{matchedUser.profile.username}</span>
                             </span>
                           </button>
                         </motion.div>
                       ) : isSearchEmpty ? (
                        <motion.div
                          key="search-empty"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.08 }}
                          className="flex h-full flex-col items-center justify-center gap-[6px] px-[20px] text-center"
                        >
                          <p
                            className="m-0 text-[14px] text-text-primary font-medium"
                            style={{
                              fontFamily: "var(--font-inter), sans-serif",
                            }}
                          >
                              {t((isUserSearchFilter && userSearch.error) || (isSoundCloudSearchFilter && soundCloudSearch.error) ? "common.error_network" : "common.no_results")}
                          </p>
                          <p
                            className="m-0 text-[12px] text-text-tertiary"
                            style={{
                              fontFamily: "var(--font-inter), sans-serif",
                            }}
                          >
                             {t("common.try_another_search")}
                          </p>
                        </motion.div>
                       ) : !isUserSearchFilter && searchResults.length > 0 ? (
                        <motion.div
                          key={`search-results-${activeFilter}`}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.08 }}
                          className="h-full w-full"
                        >
                          <SearchResultsList
                            items={searchResults}
                            isArtistSearchFilter={isArtistSearchFilter}
                            isPlaylistSearchFilter={isPlaylistSearchFilter}
                            onPlayFromSearch={handlePlayFromSearch}
                            onNavigateItem={handleNavigateItem}
                            onScroll={updateSearchMask}
                            scrollRef={searchScrollRef}
                            maskStyle={{
                              WebkitMaskImage: searchScrollMask,
                              maskImage: searchScrollMask,
                            }}
                            partialWarning={partialWarning}
                          />
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  </div>
                </motion.div>
              ) : historyItems.length > 0 ? (
                <motion.div
                  key="search-history-island"
                  initial={{ opacity: 0, y: -6, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.99 }}
                  transition={{ duration: 0.1, ease: [0.16, 1, 0.3, 1] }}
                  className="w-full max-w-[660px] lane-search-panel mt-[8px] max-h-[480px] h-auto rounded-[14px] pointer-events-auto flex flex-col overflow-hidden bg-bg-panel/90 border border-border-primary/40 backdrop-blur-2xl shadow-[0_14px_40px_rgba(0,0,0,0.28)]"
                >
                  <SearchHistoryList
                    onSelectQuery={handleSelectHistoryQuery}
                    onPlayTrack={handlePlayFromSearch}
                    onNavigateItem={handleNavigateItem}
                    onScroll={updateSearchMask}
                    scrollRef={searchScrollRef}
                    maskStyle={{
                      WebkitMaskImage: searchScrollMask,
                      maskImage: searchScrollMask,
                    }}
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>

      {isMobile && <ArtistSheet />}
      <AddToPlaylistModal />
      <DownloadTrackModal />
      <AddToLibraryModal />
      <RemoveFromPlaylistModal />
      <RemoveFromLibraryModal />
      <ImportLikesModal />
      <CreatePlaylistModal />
      <ImportReviewModal />
      {!isMobile && <SettingsModal />}
      <YoutubeSignInNotice />
      <UpdateModal />
      <UpdateToastBridge />
      {!isMobile && <WindowControls
        isFullscreen={isFullscreenPlayer}
        style={{
          ...(hasMacWindowControls && !isFullscreenPlayer
            ? { top: isEdgeToEdge ? 2 : 8, left: isEdgeToEdge ? 6 : 12 }
            : { top: isFullscreenPlayer ? 0 : isEdgeToEdge ? 12 : 18, right: isFullscreenPlayer ? 0 : isEdgeToEdge ? 12 : 18 }),
          transition: "all 0.28s cubic-bezier(0.22, 1, 0.36, 1)",
          zIndex: 80,
        }}
      />}
    </div>
  );
}
