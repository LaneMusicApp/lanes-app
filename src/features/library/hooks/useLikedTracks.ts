import { linerDb } from "@/shared/storage/linerDb";
import { useEffect, useSyncExternalStore } from "react";
import { api, ApiError, getAuthSession, toClientTrack } from "@/shared/api";
import type { Track } from "@/shared/types";
import { listLikedLocalTracks, localRecordToTrack, onLocalTracksChange } from "@/shared/media/local/localTracks";
import { loadLocalLikes } from "@/features/local/localLikesSync";
import { localEntryToTrack } from "@/features/local/localPlaylistTracks";
import { readLocalEntries } from "../services/playlistCoverMarker";
import { isNativeApp } from "@/shared/platform/native";
import { diag } from "@/shared/platform/diag";

type LikedData = { tracks: Track[]; total: number };
const EMPTY: LikedData = { tracks: [], total: 0 };
let cache: LikedData = EMPTY;
let loaded = false;
let complete = false;
let request: Promise<void> | null = null;
let activeOwner = "";
let loadGeneration = 0;
const listeners = new Set<() => void>();
let view = { data: cache, isLoading: true };
const progressListeners = new Set<() => void>();
let progressCache = cache;
let progressView = { data: cache, isLoading: true };

const optimisticOverrides = new Map<string, boolean>();
/** what a just-liked track looks like, so it shows in the list right away */
const optimisticTracks = new Map<string, Track>();
/** when each override was set: a reload that started earlier can't know about it */
const overrideAt = new Map<string, number>();
let reloadQueued = false;
// A like click is optimistic and updates the UI immediately. Background
// refreshes should not be frequent enough to replace that state with a
// temporarily stale server snapshot while the request is settling.
const LIKE_SYNC_MIN_AGE_MS = 5 * 60_000;
const LEGACY_LIKE_SYNC_MIN_AGE_MS = 15 * 60_000;
const LIKE_SYNC_POLL_MS = 60_000;
let lastRefresh = 0;
let revision: string | undefined;
let revisionProbeAfter = 0;

// liked uploads live on this device and are shown first
let localLiked: Track[] = [];
// liked uploads of the user's other devices (greyed out here)
let remoteLocalLiked: Track[] = [];

function uniqueTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    if (seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
}

function buildView(isLoading: boolean, base = cache): { data: LikedData; isLoading: boolean } {
  if (optimisticOverrides.size === 0 && localLiked.length === 0 && remoteLocalLiked.length === 0) {
    return { data: base, isLoading };
  }

  const here = new Set(localLiked.map((t) => t.id));
  const elsewhere = remoteLocalLiked.filter((t) => !here.has(t.id));
  let tracks = uniqueTracks([...localLiked, ...elsewhere, ...base.tracks]).filter(
    (t) => optimisticOverrides.get(t.id) !== false
  );
  for (const [id, liked] of optimisticOverrides) {
    if (liked && !tracks.some((t) => t.id === id)) {
      tracks = [
        optimisticTracks.get(id) ??
          ({
            id,
            title: "",
            artists: "",
            artistId: undefined,
            coverUrl: "",
            durationMs: 0,
            playCount: 0,
            likedAt: overrideAt.get(id) ?? Date.now(),
          } as Track),
        ...tracks,
      ];
    }
  }
  return { data: { tracks, total: tracks.length }, isLoading };
}

function emit(isLoading = false) {
  view = buildView(isLoading);
  listeners.forEach((l) => l());
  progressView = buildView(isLoading, progressCache);
  progressListeners.forEach((l) => l());
}

function emitProgress(isLoading: boolean, base = progressCache) {
  progressCache = base;
  progressView = buildView(isLoading, base);
  progressListeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot() {
  return view;
}

function subscribeProgress(listener: () => void) {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

function progressSnapshot() {
  return progressView;
}

const SERVER_SNAPSHOT = { data: EMPTY, isLoading: true };

function ownerKey(): string {
  const session = getAuthSession();
  return session?.user?.id ? `${session.authBackend ?? "legacy"}:${session.user.id}` : "guest";
}

function resetForOwner(nextOwner: string): void {
  if (activeOwner === nextOwner) return;
  activeOwner = nextOwner;
  loadGeneration++;
  request = null;
  reloadQueued = false;
  cache = EMPTY;
  progressCache = EMPTY;
  lastRefresh = 0;
  revision = undefined;
  revisionProbeAfter = 0;
  loaded = false;
  complete = false;
  optimisticOverrides.clear();
  optimisticTracks.clear();
  overrideAt.clear();
  remoteLocalLiked = [];
  emit(true);
}

async function recoverMissingMetadata(tracks: Track[], indices: number[], generation: number): Promise<boolean> {
  let recoveredAny = false;
  const batchSize = 4;
  for (let offset = 0; offset < indices.length && generation === loadGeneration; offset += batchSize) {
    await Promise.all(indices.slice(offset, offset + batchSize).map(async (index) => {
      const original = tracks[index];
      const details = await api.getTrack(original.id).catch(() => undefined);
      if (!details) return;
      const recovered = toClientTrack(details);
      if (recovered.title?.trim()) {
        tracks[index] = { ...recovered, id: original.id, likedAt: original.likedAt };
        recoveredAny = true;
      }
    }));
  }
  return recoveredAny;
}

function load(force = false): Promise<void> {
  resetForOwner(ownerKey());
  if (request) {
    // a reload asked for while one is running (a like / unlike just went
    // through): the running one may predate it, so run once more afterwards
    if (force) reloadQueued = true;
    return request;
  }
  const session = getAuthSession();
  if (!session?.accessToken) {
    cache = EMPTY;
    loaded = false;
    complete = false;
    emit(false);
    return Promise.resolve();
  }
  if (loaded && !force) return Promise.resolve();

  if (!loaded) emit(true);

  const startedAt = Date.now();
  lastRefresh = startedAt;
  const diagnosticStartedAt = performance.now();
  const generation = loadGeneration;
  const owner = activeOwner;
  request = (async () => {
    if (!loaded) {
      const saved = await linerDb.getLikedSnapshot(owner);
      if (generation !== loadGeneration) return;
      if (saved) {
        cache = { tracks: saved.tracks, total: saved.tracks.length };
        revision = saved.revision;
        progressCache = cache;
        loaded = true;
        complete = true;
        emit(false);
      }
    }
    let remoteLikes;
    let nextRevision: string | undefined;
    if (session.authBackend === "hyprr" && startedAt >= revisionProbeAfter) {
      const current = await api.getLikedTracksRevision().catch((error: unknown) => {
        if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 405)) throw error;
        return null;
      });
      if (generation !== loadGeneration) return;
      if (current && typeof current.revision === "string") {
        nextRevision = current.revision;
        remoteLikes = readLocalEntries(current.localLikesDescription);
        if (complete && revision === nextRevision) {
          remoteLocalLiked = remoteLikes.map(localEntryToTrack);
          const missing = cache.tracks.flatMap((track, index) => track.title?.trim() ? [] : [index]);
          if (missing.length) {
            const tracks = cache.tracks.slice();
            const recovered = await recoverMissingMetadata(tracks, missing, generation);
            if (generation !== loadGeneration) return;
            if (recovered) {
              cache = { ...cache, tracks };
              progressCache = cache;
              void linerDb.putLikedSnapshot(owner, tracks, nextRevision);
            }
          }
          lastRefresh = Date.now();
          return;
        }
      } else {
        revisionProbeAfter = startedAt + 60 * 60_000;
      }
    }
    // The last complete snapshot stays visible until the refresh finishes.
    // With no snapshot, keep showing pages as they arrive.
    const showPagesAsTheyArrive = !loaded;
    const tracks: Track[] = [];
    const missingMetadata: number[] = [];
    const previousTracks = new Map(cache.tracks.map((track) => [track.id, track]));
    const ids = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    let lastHomeBatch = 0;
    const remoteLocal = remoteLikes ?? loadLocalLikes();
    do {
      const pageStartedAt = performance.now();
      const page = await api.listLikedTracks(100, cursor, nextRevision !== undefined);
      if (generation !== loadGeneration) return;
      pages++;
      for (const { track, likedAt } of page.items) {
        const mapped = toClientTrack(track);
        if (!mapped.id || ids.has(mapped.id)) continue;
        ids.add(mapped.id);
        const known = optimisticTracks.get(mapped.id) ?? previousTracks.get(mapped.id);
        if (mapped.title?.trim()) {
          tracks.push({ ...mapped, likedAt });
        } else if (known?.title?.trim()) {
          tracks.push({ ...known, likedAt });
        } else {
          missingMetadata.push(tracks.length);
          tracks.push({ ...mapped, likedAt });
        }
      }
      cursor = page.nextCursor ?? undefined;
      if (isNativeApp()) diag(`favorites page ${pages}: received=${page.items.length} elapsed=${Math.round(performance.now() - pageStartedAt)}ms`);
      if (showPagesAsTheyArrive) {
        const partial = tracks.slice();
        emitProgress(false, { tracks: partial, total: partial.length });
        // Home only needs occasional snapshots. Publishing every 100-track
        // page made its large sections recalculate repeatedly during loading.
        if (partial.length - lastHomeBatch >= 300) {
          lastHomeBatch = partial.length;
          view = { data: buildView(true, { tracks: partial, total: partial.length }).data, isLoading: true };
          listeners.forEach((listener) => listener());
        }
      }
    } while (cursor);
    // Older likes can contain just an ID. Only look up those incomplete
    // entries, and keep their original IDs and like dates.
    await recoverMissingMetadata(tracks, missingMetadata, generation);
    if (generation !== loadGeneration) return;
    const otherDevices = await remoteLocal;
    if (generation !== loadGeneration) return;
    const currentTracks = tracks;
    cache = { tracks: currentTracks, total: currentTracks.length };
    remoteLocalLiked = otherDevices.map(localEntryToTrack);
    loaded = true;
    complete = true;
    revision = nextRevision;
    progressCache = cache;
    lastRefresh = Date.now();
    void linerDb.putLikedSnapshot(owner, currentTracks, revision);
    if (isNativeApp()) diag(`favorites load: pages=${pages} tracks=${currentTracks.length} elapsed=${Math.round(performance.now() - diagnosticStartedAt)}ms`);
    // keep the optimistic state the server doesn't show yet: overrides made
    // after this reload started, or that it doesn't agree with yet
    for (const [id, liked] of optimisticOverrides) {
      const at = overrideAt.get(id) ?? 0;
      const agrees = ids.has(id) === liked;
      if (agrees || (at < startedAt && Date.now() - at > 30_000)) {
        optimisticOverrides.delete(id);
        optimisticTracks.delete(id);
        overrideAt.delete(id);
      }
    }
    emit(false);
  })()
    .catch((error) => {
      if (isNativeApp()) diag(`favorites load: failed after ${Math.round(performance.now() - diagnosticStartedAt)}ms (${error instanceof Error ? error.message.slice(0, 100) : String(error).slice(0, 100)})`);
      if (generation === loadGeneration && !loaded) {
        // Show the pages already received and keep them eligible for refresh.
        cache = progressCache;
        loaded = true;
      }
    })
    .finally(() => {
      if (generation !== loadGeneration) return;
      request = null;
      emit(false);
      if (reloadQueued) {
        reloadQueued = false;
        void load(true);
      }
    });
  return request;
}

export function applyOptimisticLike(trackId: string, track?: Track): () => void {
  if (track?.title?.trim()) optimisticTracks.set(trackId, { ...track, id: trackId, likedAt: track.likedAt ?? Date.now() });
  const prev = optimisticOverrides.get(trackId);
  optimisticOverrides.set(trackId, true);
  overrideAt.set(trackId, Date.now());
  emit(false);
  return () => {
    if (prev === undefined) optimisticOverrides.delete(trackId);
    else optimisticOverrides.set(trackId, prev);
    emit(false);
  };
}

export function applyOptimisticUnlike(trackId: string): () => void {
  const prev = optimisticOverrides.get(trackId);
  optimisticOverrides.set(trackId, false);
  overrideAt.set(trackId, Date.now());
  emit(false);
  return () => {
    if (prev === undefined) optimisticOverrides.delete(trackId);
    else optimisticOverrides.set(trackId, prev);
    emit(false);
  };
}

if (typeof window !== "undefined") {
  const syncMinAge = () => getAuthSession()?.authBackend === "hyprr" && Date.now() >= revisionProbeAfter
    ? LIKE_SYNC_MIN_AGE_MS : LEGACY_LIKE_SYNC_MIN_AGE_MS;
  const handleRefresh = (event: Event) => {
    const remoteChange = event instanceof CustomEvent && event.detail?.remote === true;
    const nextOwner = ownerKey();
    const ownerChanged = activeOwner !== nextOwner;
    resetForOwner(nextOwner);
    const session = getAuthSession();
    if (!session?.accessToken) {
      cache = EMPTY;
      progressCache = EMPTY;
      loaded = false;
      complete = false;
      optimisticOverrides.clear();
      overrideAt.clear();
      emit(false);
    } else if (remoteChange || ownerChanged || Date.now() - lastRefresh >= syncMinAge()) {
      // Remote changes invalidate the snapshot. Keep throttling local events
      // such as cover edits, which can arrive repeatedly during one import.
      void load(true);
    }
  };
  window.addEventListener("library:changed", handleRefresh);
  window.addEventListener("auth:changed", handleRefresh);

  // Likes made on another device: refresh when this app returns to the
  // foreground if the snapshot is stale, then poll while it remains visible.
  const refreshIfStale = () => {
    if (!loaded || request || document.visibilityState !== "visible" || Date.now() - lastRefresh < syncMinAge()) return;
    void load(true);
  };
  window.addEventListener("focus", refreshIfStale);
  window.addEventListener("online", refreshIfStale);
  document.addEventListener("visibilitychange", refreshIfStale);
  setInterval(refreshIfStale, LIKE_SYNC_POLL_MS);
}

export function useLikedTracks() {
  const state = useSyncExternalStore(subscribe, snapshot, () => SERVER_SNAPSHOT);
  useEffect(() => {
    void load();
  }, []);
  return state;
}

/** Used only by the likes page so its rows can appear per API page without
 * forcing unrelated screens such as Home to rerender on each response. */
export function useLikedTracksProgressively() {
  const state = useSyncExternalStore(subscribeProgress, progressSnapshot, () => SERVER_SNAPSHOT);
  useEffect(() => {
    void load();
  }, []);
  return state;
}

export function useLikedTrackCount() {
  const { data, isLoading } = useLikedTracks();
  return { data: data.total, isLoading };
}

if (typeof window !== "undefined" && typeof indexedDB !== "undefined") {
  const refreshLocal = () =>
    listLikedLocalTracks()
      .then((records) => {
        localLiked = records.map((record) => ({
          ...localRecordToTrack(record),
          likedAt: record.likedAt,
        }));
        emit(view.isLoading);
      })
      .catch(() => undefined);
  void refreshLocal();
  onLocalTracksChange(() => void refreshLocal());
}

// Shared with the background download worker; views and downloads use the same likes snapshot.
export const likedTracksSnapshot = () => view.data.tracks;
export const subscribeLikedTracks = subscribe;
export const loadLikedTracks = load;

/** Reuse the account's server pages once they cover the recommendation sample. */
export function likedTracksForSignals(limit: number): Track[] | undefined {
  if (activeOwner !== ownerKey() || activeOwner === "guest" || Date.now() - lastRefresh >= LIKE_SYNC_MIN_AGE_MS) {
    return undefined;
  }
  const available = loaded ? cache.tracks : progressCache.tracks;
  if (available.length >= limit || complete) return available.slice(0, limit);
  return undefined;
}
