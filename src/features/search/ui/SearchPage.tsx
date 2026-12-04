import { useCallback, useDeferredValue, useEffect, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import {
  AlbumFill, BookmarksFill, CloseLine, GridFill, Music2Fill, PlaylistFill,
  SearchLine, User2Fill, YoutubeFill,
} from "@mingcute/react";
import { FaSoundcloud } from "react-icons/fa";
import { useTranslation } from "@/languages";
import { mediaUrl, toClientTrack, toMaxQualityAvatarUrl } from "@/shared/api";
import { artistHref } from "@/shared/media/artistIdentity";
import { playerEngine } from "@/features/player";
import Button from "@/shared/ui/Button";
import { debouncedStorage } from "@/shared/utils/storage";
import { useAuthStore } from "@/features/auth";
import { getAuthSession } from "@/shared/api/auth-session";
import UserAvatar from "@/shared/ui/UserAvatar";
import { useLibrarySearch } from "../hooks/useLibrarySearch";
import { soundCloudLabel, usePageSearch, type PageSearchFilter } from "../hooks/usePageSearch";
import { useSearchPageStore } from "../store/searchPageStore";
import { useSearchHistoryStore } from "../store/searchHistoryStore";
import RecommendedArtists from "./RecommendedArtists";
import SearchResultsList from "./SearchResultsList";
import SearchHistoryList from "./SearchHistoryList";

const filters: { key: PageSearchFilter; label: string; icon: React.ComponentType<{ size?: number }> }[] = [
  { key: "all", label: "common.all", icon: GridFill },
  { key: "user", label: "search.user_profiles", icon: User2Fill },
  { key: "library", label: "search.library", icon: BookmarksFill },
  { key: "track", label: "common.songs", icon: Music2Fill },
  { key: "youtube", label: "search.youtube", icon: YoutubeFill },
  { key: "soundcloud", label: soundCloudLabel, icon: FaSoundcloud },
  { key: "artist", label: "common.artists", icon: User2Fill },
  { key: "album", label: "common.albums", icon: AlbumFill },
  { key: "playlist", label: "common.playlists", icon: PlaylistFill },
];

function displayItem(item: any) {
  const coverUrl = item.cover ? mediaUrl(item.cover.url) : item.coverUrl ?? "";
  if (item.type === "track") return { ...item, ...toClientTrack(item), _type: "track" };
  return {
    ...item, _type: item.type, title: item.title ?? item.name,
    coverUrl: item.type === "artist" ? toMaxQualityAvatarUrl(coverUrl) : coverUrl,
    artists: Array.isArray(item.artists) ? item.artists.map((artist: any) => artist.name).join(", ") : item.artists ?? item.artist ?? item.author ?? item.owner ?? "",
  };
}

/** Search owns its input and results; typing never rerenders the app shell. */
export default function SearchPage() {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { query, filter, setQuery, setFilter } = useSearchPageStore();
  const historyCount = useSearchHistoryStore((state) => state.items.length);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchParams.get("focus") !== "1") return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [searchParams]);
  const addHistory = useSearchHistoryStore((state) => state.addItem);
  const deferredQuery = useDeferredValue(query);
  const signedIn = useAuthStore(state => !!state.user);
  const backend = signedIn ? getAuthSession()?.authBackend ?? "liner" : "liner";
  const activeFilter = query.trimStart().startsWith("@") ? "user" : filter;
  const search = usePageSearch(query, activeFilter, backend);
  const minQueryLength = activeFilter === "library" ? 2 : 1;
  const foundUser = search.items.find(item => item.type === "user");
  const local = useLibrarySearch(deferredQuery, (activeFilter === "all" || activeFilter === "library") && deferredQuery.trim().length >= 2);
  const hasQuery = query.trim().length > 0;
  const results = useMemo(() => {
    const catalog = search.items.filter(item => item.type !== "user").map(displayItem);
    if (filter === "library") return local;
    if (filter !== "all") return catalog;
    const seen = new Set(local.map((item) => `${item._type}:${item.id}`));
    return [...local, ...catalog.filter((item) => !seen.has(`${item._type}:${item.id}`))];
  }, [search.items, local, filter]);

  const rememberQuery = useCallback((value: string) => {
    const title = value.trim();
    if (title.length < 2) return;
    addHistory({ id: `query:${title.toLowerCase()}`, type: "query", title });
  }, [addHistory]);

  // Keep completed searches even when the keyboard's Search key wasn't pressed.
  useEffect(() => {
    if (query.trim().length < 2 || search.loading || search.error) return;
    const timer = setTimeout(() => rememberQuery(query), 500);
    return () => clearTimeout(timer);
  }, [query, search.loading, search.error, rememberQuery]);
  useEffect(() => () => debouncedStorage.flush(), []);

  const play = useCallback((track: any) => {
    input.current?.blur();
    playerEngine.primeUserGesture();
    rememberQuery(useSearchPageStore.getState().query);
    const { _queue, _context, ...plain } = track;
    addHistory({ id: track.id, type: "track", title: track.title, subtitle: track.artists, coverUrl: track.coverUrl, durationMs: track.durationMs, explicit: track.explicit, itemData: plain });
    void playerEngine.playTrack(plain, _queue?.length ? _queue : [plain], _context ?? `${track.title} Radio`, track.coverUrl);
  }, [addHistory, rememberQuery]);

  const open = useCallback((item: any) => {
    input.current?.blur();
    rememberQuery(useSearchPageStore.getState().query);
    const type = item._type ?? item.type;
    addHistory({ id: item.id, type: type === "artist" ? "artist" : type === "album" ? "album" : "playlist", title: item.title ?? item.name, subtitle: item.artists, coverUrl: item.coverUrl, itemData: item });
    navigate(type === "artist"
      ? artistHref(item.id, item.name ?? item.title)
      : item._href ?? `/collection?type=${type === "album" ? "album" : "playlist"}&id=${encodeURIComponent(item.id)}`);
  }, [navigate, addHistory, rememberQuery]);

  const rememberArtist = useCallback((artist: { id: string; name: string }) => {
    input.current?.blur();
    rememberQuery(useSearchPageStore.getState().query);
    addHistory({ id: artist.id, type: "artist", title: artist.name, itemData: { ...artist, title: artist.name, _type: "artist" } });
  }, [addHistory, rememberQuery]);

  return (
    <section className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-bg-primary" style={{ paddingTop: "calc(var(--lane-safe-top, 0px) + 12px)", paddingBottom: "var(--lane-dock-h, 120px)", fontFamily: "var(--font-inter), sans-serif" }}>
      <header className="shrink-0 px-[16px] pb-[10px]">
        <h1 className="m-0 mb-[14px] text-[26px] font-bold text-text-primary">{t("common.search")}</h1>
        <form data-liquid-glass="field" className="flex h-[48px] items-center gap-[10px] rounded-[12px] bg-bg-panel px-[12px]" role="search" onSubmit={(event) => { event.preventDefault(); rememberQuery(query); void search.runNow(); input.current?.blur(); }}>
          {search.loading ? <span role="status" aria-label={t("common.loading")} className="h-[20px] w-[20px] shrink-0 animate-spin rounded-full border-2 border-text-secondary border-t-transparent" /> : <SearchLine size={21} className="shrink-0 text-text-secondary" />}
          <input ref={input} type="search" enterKeyHint="search" autoComplete="off" autoCapitalize="none" spellCheck={false} aria-label={t("common.search")} placeholder={t("search.placeholder")} value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 border-0 bg-transparent text-[16px] text-text-primary outline-none [&::-webkit-search-cancel-button]:hidden" />
          {hasQuery && <button type="button" aria-label={t("common.clear_search")} className="flex h-[36px] w-[36px] shrink-0 items-center justify-center border-0 bg-transparent text-text-secondary" onClick={() => { setQuery(""); input.current?.focus(); }}><CloseLine size={20} /></button>}
        </form>
        {hasQuery && <motion.div layoutScroll className="isolate mt-[12px] flex gap-[6px] overflow-x-auto pb-[2px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label={t("common.search")}>
          {filters.map(({ key, label, icon: Icon }) => {
            const selected = key === activeFilter;
            return <button key={key} type="button" aria-pressed={selected} onClick={() => {
              if (key !== "user" && query.trimStart().startsWith("@")) setQuery(query.trimStart().slice(1));
              setFilter(key);
            }} className={`relative flex h-[32px] shrink-0 items-center rounded-[10px] border-0 bg-bg-panel px-[12px] text-[13px] motion-safe:transition-colors ${selected ? "text-bg-primary" : "text-text-secondary"}`}>
              {selected && <motion.span
                aria-hidden="true"
                layoutId={reduceMotion ? undefined : "mobile-search-active-filter"}
                transition={{ type: "spring", stiffness: 450, damping: 35 }}
                className="pointer-events-none absolute inset-0 z-10 rounded-[10px] bg-text-primary"
              />}
              <span className="relative z-20 flex items-center gap-[6px]"><Icon size={15} />{key === "soundcloud" ? label : t(label)}</span>
            </button>;
          })}
        </motion.div>}
      </header>
      <div className="relative min-h-0 flex-1">
        {!hasQuery ? <div className="lane-vertical-scroll h-full overflow-y-auto">
          {historyCount > 0 && <SearchHistoryList onSelectQuery={(value) => { setQuery(value); rememberQuery(value); input.current?.blur(); }} onPlayTrack={play} onNavigateItem={open} onOpenArtist={rememberArtist} />}
          <RecommendedArtists />
        </div> : query.trim().length < minQueryLength ? null : foundUser ? (
          <button type="button" className="mx-4 box-border flex w-[calc(100%-2rem)] items-center gap-3 rounded-xl border-0 bg-bg-panel p-3 text-left text-text-primary"
            onClick={() => {
              rememberQuery(query);
              input.current?.blur();
              navigate(`/user?${new URLSearchParams({ username: foundUser.profile.username, backend: foundUser.backend })}`);
            }}>
            <UserAvatar user={foundUser.profile} size={44} />
            <span className="min-w-0">
              <strong className="block truncate">{foundUser.profile.displayName || foundUser.profile.username}</strong>
              <span className="block truncate text-text-secondary">@{foundUser.profile.username}</span>
            </span>
          </button>
        ) : <>
          {results.length > 0 ? <SearchResultsList items={results} isArtistSearchFilter={filter === "artist"} isPlaylistSearchFilter={filter === "playlist"} onPlayFromSearch={play} onNavigateItem={open} onOpenArtist={rememberArtist} /> : search.loading ? <div role="status" className="flex h-full items-center justify-center gap-[10px] text-[14px] text-text-secondary"><span className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-text-secondary border-t-transparent" />{t("common.loading")}</div> : <div className="flex h-full flex-col items-center justify-center gap-[12px] px-[24px] text-center text-text-secondary"><p>{search.error ? t("common.error_network") : t("common.no_results")}</p>{search.error && <Button variant="secondary" onClick={() => void search.runNow()}><SearchLine size={18} />{t("common.search")}</Button>}</div>}
        </>}
      </div>
    </section>
  );
}
