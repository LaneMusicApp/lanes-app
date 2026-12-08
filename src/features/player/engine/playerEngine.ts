import { getPlaybackOutbox, playbackOwner, startPlaybackOutbox } from "@/shared/api/playbackOutboxRuntime";
import { getLyricsCacheSource, needsLyricsRefresh } from "@/features/lyrics/store/lyricsRefresh";
import { hasSuspiciousLrclibTiming } from "@/shared/media/lyrics/lrcTiming";
import { EQ_MAX_CUSTOM_PRESETS, EQ_PRESET_NAME_MAX } from "./equalizer";
import { cleanTrackTitle } from "@/shared/utils/trackTitle";
import { diag } from "@/shared/platform/diag";
import { isNativeApp } from "@/shared/platform/native";
import { normalizeNativeDuration } from "@/shared/platform/nativeAudio";
import {
  usePlayerStore,
  type PlayerCommand,
  type PlayerStatus,
  type RepeatMode,
  type PlayerState,
} from "../store/playerStore";
import { playerRuntime } from "./playerRuntime";
import { isRadioContext, NATIVE_QUEUE_AHEAD, shouldRefillRadio } from "./radioMode";
import { canRecommend, useRecommendationPreferences } from "../store/recommendationPreferences";
import { pitchShifter } from "./pitchShifter";
import { isLocalTrackId } from "@/shared/media/local/localTracks";
import { CUSTOM_LYRICS_EVENT, customLyricsCandidate, getCustomLyrics } from "@/shared/media/lyrics/customLyrics";
import {
  api,
  type ApiRadioTrack,
  type LyricsCandidate,
  type LyricsSyncLevel,
  type PlaybackContext,
  type RecordPlaybackEventRequest,
} from "@/shared/api";
import { toClientTrack } from "@/shared/api/track";
import { log } from "@/shared/utils/logger";
import {
  parseRawLyrics,
  useLyricsStore,
  lyricsCache,
  shouldCacheLyricsCandidate,
  compareLyricsCandidates,
  isBetterLyricsCandidate,
  type CachedLyricsItem,
} from "@/features/lyrics";
import { preloadCoverArt } from "@/features/covers";
import { preloadTrackArtistAvatars } from "@/features/artist/hooks/artistAvatarCache";
import { linerDb, type CachedLyricsRecord } from "@/shared/storage";
import { debouncedStorage } from "@/shared/utils/storage";
import { showToast } from "@/shared/ui";
import { createTranslatorSync, getStoredLocale } from "@/languages";
import type { Track } from "@/shared/types";

const MAX_CONSECUTIVE_AUTO_SKIPS = 3;

export { usePlayerStore, type PlayerStatus, type RepeatMode, type PlayerState };

// ---- Lane Connect hooks ----------------------------------------------------
// While this device only mirrors playback that runs on another device, the
// transport controls are forwarded there instead of touching local audio.
export type RemoteAction =
  | { type: "toggle" }
  | { type: "play" }
  | { type: "pause" }
  | { type: "next" }
  | { type: "prev"; forceTrackChange?: boolean }
  | { type: "seek"; positionMs: number }
  | { type: "volume"; volume: number }
  | { type: "rate"; rate: number }
  | { type: "pitch"; semitones: number }
  | { type: "reorder"; fromIndex: number; toIndex: number }
  /** a new track / queue picked while mirroring: start it over there */
  | { type: "load"; queue: Track[]; index: number; context: string | null };

let remoteInterceptor: ((action: RemoteAction) => boolean) | null = null;
let localPlayListener: (() => void) | null = null;

export function setRemoteHooks(
  interceptor: ((action: RemoteAction) => boolean) | null,
  onLocalPlay: (() => void) | null,
): void {
  remoteInterceptor = interceptor;
  localPlayListener = onLocalPlay;
}

// ---- custom radio sources ---------------------------------------------------
// A radio context can be refilled by its own source (My Vibe picks fresh seeds
// from the listener's taste on every refill) instead of "similar to one track".
type RadioRefill = (context: string, queue: Track[]) => Promise<Track[]> | null;
let radioRefill: RadioRefill | null = null;

export function setRadioRefillProvider(provider: RadioRefill | null): void {
  radioRefill = provider;
}

function forwarded(action: RemoteAction): boolean {
  return remoteInterceptor ? remoteInterceptor(action) : false;
}

function shuffleArray<T>(array: T[]): T[] {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function restoreOriginalRelativeOrder<T>(currentUpcoming: T[], referenceList: T[]): T[] {
  if (referenceList.length === 0) return currentUpcoming;
  const originalPosMap = new Map<unknown, number>();
  referenceList.forEach((item: unknown, idx) => {
    const key = (item as { id?: string })?.id ?? item;
    if (!originalPosMap.has(key)) {
      originalPosMap.set(key, idx);
    }
  });

  return [...currentUpcoming].sort((a: unknown, b: unknown) => {
    const keyA = (a as { id?: string })?.id ?? a;
    const keyB = (b as { id?: string })?.id ?? b;
    const posA = originalPosMap.has(keyA) ? originalPosMap.get(keyA)! : Number.MAX_SAFE_INTEGER;
    const posB = originalPosMap.has(keyB) ? originalPosMap.get(keyB)! : Number.MAX_SAFE_INTEGER;
    return posA - posB;
  });
}

function parsePlaybackContext(context: string | null): PlaybackContext | undefined {
  if (!context) return undefined;
  if (context.includes(":")) {
    const [type, ...rest] = context.split(":");
    return { type, id: rest.join(":") };
  }
  return { type: context };
}

// fresh station instance id so the backend can tell paginated waves apart
// even when seed + history windows coincide
function newRadioWaveId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `wave-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
}

type LyricsHint = { title: string; artist: string; durationMs?: number };

function lyricsHint(track: Track): LyricsHint {
  const artist = track.artistList?.map(({ name }) => name.trim()).filter(Boolean).join(", ") || track.artists;
  return { title: track.title, artist: artist.trim(), durationMs: track.durationMs };
}

class PlaybackTelemetryTracker {
  private owner: string | null = null;
  private listenedAt: string | undefined;
  private activeTrackId: string | null = null;
  private activeTrack: Track | null = null;
  private playbackSessionId: string = "";
  private listeningSessionId: string = "";
  private lastActivityTime: number = 0;
  private trackDurationMs = 0;
  private playedDurationMs = 0;
  private lastTickTime: number | null = null;
  private completed = false;
  private loopCount = 0;
  private hasSeekBackward = false;
  private context?: PlaybackContext;
  private lastProgressReportAt = 0;
  private readonly SESSION_TIMEOUT_MS = 30 * 60 * 1000;

  private getOrCreateListeningSession(): string {
    const now = Date.now();
    if (!this.listeningSessionId || now - this.lastActivityTime > this.SESSION_TIMEOUT_MS) {
      this.listeningSessionId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `ls_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    }
    this.lastActivityTime = now;
    return this.listeningSessionId;
  }

  private generatePlaybackSessionId(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `ps_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  public startTrack(track: Track, contextStr: string | null) {
    this.flushCurrentTrack();

    this.owner = playbackOwner();
    this.listenedAt = undefined;
    this.playbackSessionId = this.generatePlaybackSessionId();
    this.activeTrackId = track.id;
    this.activeTrack = track;
    this.trackDurationMs = track.durationMs ?? 0;
    this.playedDurationMs = 0;
    this.lastTickTime = null;
    this.completed = false;
    this.loopCount = 0;
    this.hasSeekBackward = false;
    this.context = parsePlaybackContext(contextStr);
    this.getOrCreateListeningSession();
  }

  public ensureTrack(track: Track, context: string | null, isPlaying: boolean): void {
    if (this.activeTrackId === track.id) return;
    this.startTrack(track, context);
    if (isPlaying) this.onPlaying();
  }

  public onPlaying() {
    if (!this.activeTrackId) return;
    const now = Date.now();
    if (!this.listenedAt) {
      this.owner ??= playbackOwner();
      this.listenedAt = new Date(now).toISOString();
    }
    this.lastTickTime = now;
    this.lastActivityTime = now;
  }

  public onPausedOrStopped() {
    const now = Date.now();
    this.lastActivityTime = now;
    if (this.lastTickTime !== null) {
      const delta = now - this.lastTickTime;
      if (delta > 0 && delta < 10000) {
        this.playedDurationMs += delta;
      }
      this.lastTickTime = null;
    }
  }

  public onTick(isPlaying: boolean) {
    if (!this.activeTrackId) return;

    const now = Date.now();
    this.lastActivityTime = now;

    if (isPlaying) {
      if (!this.listenedAt) {
        this.owner = playbackOwner();
        this.listenedAt = new Date(now).toISOString();
      }
      if (this.lastTickTime !== null) {
        const delta = now - this.lastTickTime;
        if (delta > 0 && delta < 5000) {
          this.playedDurationMs += delta;
        }
      }
      this.lastTickTime = now;
    } else {
      this.onPausedOrStopped();
    }

    // Persist a checkpoint during long tracks. In background playback the app
    // may be suspended before the next track transition, which used to be the
    // only time we sent this session to the server.
    if (isPlaying && this.playedDurationMs >= 30_000 && now - this.lastProgressReportAt >= 30_000) {
      void this.reportProgress();
    }
  }

  private reportProgress(): Promise<void> {
    if (!this.activeTrackId || !this.activeTrack || this.playedDurationMs < 3_000) return Promise.resolve();
    this.lastProgressReportAt = Date.now();
    // enqueue persists synchronously, even while a previous upload is pending.
    return this.sendEvent(this.buildPayload(false));
  }

  public onOwnerChanged(track: Track | null, context: string | null, isPlaying: boolean): void {
    if (this.owner === playbackOwner()) return;
    // Split at login/logout rather than attributing another account's playback
    // to whichever account started this track.
    void this.flushCurrentTrack();
    this.listeningSessionId = "";
    this.owner = playbackOwner();
    if (track) {
      this.startTrack(track, context);
      if (isPlaying) this.onPlaying();
    }
  }

  private buildPayload(completed: boolean): RecordPlaybackEventRequest {
    const snap = this.activeTrack!;
    const durationMs = this.trackDurationMs > 0 ? this.trackDurationMs : this.playedDurationMs;
    const artistsList = snap.artistList?.length
      ? snap.artistList.map((a) => ({ id: a.id || "unknown", name: a.name }))
      : (snap.artists
          ? snap.artists.split(",").map((name) => ({ id: snap.artistId || "unknown", name: name.trim() }))
          : [{ id: "unknown", name: "Unknown Artist" }]);
    return {
      playbackSessionId: this.playbackSessionId,
      listenedAt: this.listenedAt,
      listeningSessionId: this.listeningSessionId,
      trackId: this.activeTrackId!,
      trackSnapshot: {
        id: snap.id,
        title: snap.title || "Unknown Track",
        artists: artistsList,
        album: snap.album ? { id: snap.album.id || "", title: snap.album.title || "" } : undefined,
        cover: snap.coverUrl ? { url: snap.coverUrl, width: 512, height: 512 } : undefined,
        durationMs: snap.durationMs || this.trackDurationMs,
      },
      playedDurationMs: Math.round(this.playedDurationMs),
      trackDurationMs: this.trackDurationMs > 0 ? this.trackDurationMs : undefined,
      completionRate: Number(Math.min(1, Math.max(0, (durationMs > 0 ? this.playedDurationMs / durationMs : 0))).toFixed(4)),
      completed,
      skipped: !completed && this.playedDurationMs < 30_000,
      loopCount: this.loopCount,
      hasSeekBackward: this.hasSeekBackward,
      context: this.context,
    };
  }

  public recordSeekBackward() {
    this.hasSeekBackward = true;
    this.lastActivityTime = Date.now();
  }

  public onTrackLooped() {
    if (!this.activeTrackId) return;
    this.loopCount += 1;
    this.lastActivityTime = Date.now();
  }

  public onTrackCompleted(isRepeatOne: boolean = false) {
    if (!this.activeTrackId) return;
    this.onPausedOrStopped();
    this.completed = true;
    if (isRepeatOne) {
      this.loopCount += 1;
    }
  }

  public flushCurrentTrack(): Promise<void> {
    if (!this.activeTrackId) return Promise.resolve();
    this.onPausedOrStopped();
    let reported: Promise<void> = Promise.resolve();

    if (this.playedDurationMs >= 3000 || this.completed) {
      // Finalize using the same session ID as background checkpoints.
      reported = this.sendEvent(this.buildPayload(this.completed));
    }

    this.activeTrackId = null;
    this.activeTrack = null;
    this.playbackSessionId = "";
    this.lastTickTime = null;
    this.playedDurationMs = 0;
    this.completed = false;
    this.loopCount = 0;
    this.hasSeekBackward = false;
    this.lastProgressReportAt = 0;
    return reported;
  }

  private sendEvent(payload: RecordPlaybackEventRequest): Promise<void> {
    // uploaded files exist only on this device; the server cannot resolve them
    if (isLocalTrackId((payload as { trackId?: string }).trackId)) return Promise.resolve();
    if (!this.owner) return Promise.resolve();
    return getPlaybackOutbox().enqueue(this.owner, payload);
  }
}

const trackIdNow = (state: PlayerState) => state.currentTrack?.id || null;

class PlayerEngine {
  private sessionId = 0;
  private lyricsLoadToken = 0;
  private lyricsAbort: AbortController | null = null;
  private currentLyricsTrackId: string | null = null;
  private masterPlaylist: Track[] = [];
  private originalUpcomingQueue: Track[] = [];
  private telemetry = new PlaybackTelemetryTracker();
  private radioAppendTimeout: ReturnType<typeof setTimeout> | null = null;
  private radioWaveId: string | null = null;
  // single in-flight similar-tracks request, so a refill and an end-of-queue wait share it
  private radioFetchInFlight: Promise<void> | null = null;
  private consecutiveAutoSkips = 0;
  private lastPreloadKey: string | null = null;
  private inFlightLyricsPrefetches = new Map<string, Promise<void>>();

  constructor() {
    usePlayerStore.setState({
      dispatch: this.dispatch.bind(this),
    });

    if (playerRuntime) {
      playerRuntime.onEnded = () => {
        const isRepeatOne = usePlayerStore.getState().repeat === "one";
        this.telemetry.onTrackCompleted(isRepeatOne);
      };
      playerRuntime.onLoop = () => this.telemetry.onTrackLooped();
      playerRuntime.setRepeatOne(usePlayerStore.getState().repeat === "one");
      playerRuntime.onError = (info) => this.handlePlaybackError(info);
    }

    if (typeof window !== "undefined") {
      const g = window as any;
      if (g.__playerEngineUnsub) {
        g.__playerEngineUnsub();
      }

      const beforeUnload = () => { void this.telemetry.flushCurrentTrack(); };
      const authChanged = () => {
        const state = usePlayerStore.getState();
        this.telemetry.onOwnerChanged(state.currentTrack, state.playbackContext, state.status === "playing");
      };
      window.addEventListener("beforeunload", beforeUnload);
      window.addEventListener("auth:changed", authChanged);

      let prevTrackId: string | null =
        usePlayerStore.getState().currentTrack?.id || null;
      let prevStatus: string = "idle";
      let newTrack = false;
      let prevRepeat = usePlayerStore.getState().repeat;
      let prevQueue = usePlayerStore.getState().queue;
      const unsub = usePlayerStore.subscribe((state) => {
        // what plays next changed (repeat mode, the queue): hand it over again
        if (state.repeat !== prevRepeat || state.queue !== prevQueue) {
          if (state.repeat !== prevRepeat) playerRuntime?.setRepeatOne(state.repeat === "one");
          prevRepeat = state.repeat;
          prevQueue = state.queue;
          this.lastPreloadKey = null;
          if (state.currentTrack && trackIdNow(state) === prevTrackId) this.preloadNextTrack(state);
        }
        const trackId = state.currentTrack?.id || null;
        if (trackId !== prevTrackId) {
          prevTrackId = trackId;
          newTrack = true;
          this.lastPreloadKey = null;
          if (state.currentTrack) {
            this.telemetry.startTrack(state.currentTrack, state.playbackContext);
            preloadTrackArtistAvatars(state.currentTrack);
          } else {
            this.telemetry.flushCurrentTrack();
          }
          void this.fetchLyricsForTrack(state.currentTrack);
          this.preloadNextTrack(state);
        }

        if (state.status === "playing") {
          this.telemetry.onTick(true);
        } else {
          this.telemetry.onTick(false);
        }

        if (state.status !== prevStatus || newTrack) {
          if (state.status === "playing") {
            this.telemetry.onPlaying();
            this.consecutiveAutoSkips = 0;
          } else if (state.status === "paused" || state.status === "idle") {
            this.telemetry.onPausedOrStopped();
          }
          prevStatus = state.status;
          void this.syncDiscordPresence(state, newTrack);
          newTrack = false;
        }
      });

      const unsubscribeOutbox = startPlaybackOutbox();
      const unsubscribePreferences = useRecommendationPreferences.subscribe(() => this.pruneRecommendations());
      g.__playerEngineUnsub = () => {
        unsub();
        unsubscribePreferences();
        unsubscribeOutbox();
        window.removeEventListener("beforeunload", beforeUnload);
        window.removeEventListener("auth:changed", authChanged);
      };

      const restoreLyricsForHydratedTrack = () => {
        this.pruneRecommendations(true);
        const state = usePlayerStore.getState();
        const restoredTrack = state.currentTrack;
        if (restoredTrack) {
          prevTrackId = restoredTrack.id;
          this.telemetry.ensureTrack(restoredTrack, state.playbackContext, state.status === "playing");
          preloadTrackArtistAvatars(restoredTrack);
          void this.fetchLyricsForTrack(restoredTrack);
          this.preloadNextTrack(state);
        }
      };

      if (usePlayerStore.persist.hasHydrated()) {
        restoreLyricsForHydratedTrack();
      } else {
        usePlayerStore.persist.onFinishHydration(restoreLyricsForHydratedTrack);
      }
    }
  }

  public subscribe(listener: () => void): () => void {
    return usePlayerStore.subscribe(listener);
  }

  public getSnapshot(): PlayerState {
    return usePlayerStore.getState();
  }

  public primeUserGesture(): void {
    // Intentionally a no-op placeholder for gesture priming
  }

  public dispatch(command: PlayerCommand): void {
    switch (command.type) {
      case "PLAY_REQUESTED":
        void this.playTrack(
          command.track,
          command.queue,
          command.context,
          command.contextCover,
        );
        break;
      case "PAUSE_REQUESTED":
        this.pause();
        break;
      case "RESUME_REQUESTED":
        this.resume();
        break;
      case "SEEK_COMMITTED":
        this.seek(command.positionMs);
        break;
      case "SKIP_NEXT":
        void this.skipNext(command.isAutoEnd);
        break;
      case "SKIP_PREVIOUS":
        void this.skipPrevious();
        break;
      case "SET_VOLUME":
        this.setVolume(command.volume);
        break;
      case "SET_PLAYBACK_RATE":
        this.setPlaybackRate(command.rate);
        break;
      case "SET_PITCH_SEMITONES":
        this.setPitchSemitones(command.semitones);
        break;
      case "TOGGLE_PLAY_PAUSE":
        this.togglePlayPause();
        break;
    }
  }

  public async playTrack(
    track: Track,
    queue?: Track[],
    context?: string | null,
    contextCover?: string | null,
    queueIndex?: number,
    preserveQueue?: boolean,
    startPositionMs = 0,
  ): Promise<void> {
    const requestStartedAt = performance.now();
    if (remoteInterceptor) {
      const wanted = queue ?? [track];
      const at = queueIndex ?? wanted.findIndex((item) => item.id === track.id);
      const index = at >= 0 && wanted[at]?.id === track.id ? at : -1;
      const forwardQueue = index >= 0 ? wanted : [track];
      if (
        forwarded({
          type: "load",
          queue: forwardQueue,
          index: Math.max(0, index),
          context: context === undefined ? usePlayerStore.getState().playbackContext : context,
        })
      ) {
        return;
      }
    }
    localPlayListener?.();
    const store = usePlayerStore.getState();
    const nextQueue = this.normalizeQueue(queue ?? [track], track);
    const nextIndex =
      queueIndex !== undefined
        ? queueIndex
        : Math.max(
            0,
            nextQueue.findIndex((item) => item.id === track.id),
          );

    this.sessionId += 1;
    const mySession = this.sessionId;
    this.radioWaveId = newRadioWaveId();

    if (context !== undefined) {
      store.setPlaybackContext(context);
    }
    if (contextCover !== undefined) {
      store.setPlaybackContextCover(contextCover);
    }
    let finalQueue = nextQueue;
    let finalIndex = nextIndex;

    const isSelectingFromCurrentQueue =
      preserveQueue === true ||
      (queueIndex !== undefined &&
        store.queue.length > 0 &&
        store.queue.length === nextQueue.length &&
        store.queue[queueIndex]?.id === track.id);

    if (!isSelectingFromCurrentQueue) {
      this.masterPlaylist = [...nextQueue];
    }

    if (!isSelectingFromCurrentQueue && store.shuffle && nextQueue.length > 1) {
      // Keep earlier queue entries behind the selected track so the player
      // still has a real previous item and artwork to swipe back to.
      const selectedTrackItem = nextQueue[nextIndex] ?? track;
      const previous = nextQueue.slice(0, nextIndex);
      const others = nextQueue.slice(nextIndex + 1);
      this.originalUpcomingQueue = [...others];
      finalQueue = [...previous, selectedTrackItem, ...shuffleArray(others)];
      finalIndex = previous.length;
    } else if (!isSelectingFromCurrentQueue) {
      this.originalUpcomingQueue = [];
    }

    store.setQueue(finalQueue);

    const selectedTrack = finalQueue[finalIndex] ?? track;
    if (isNativeApp()) {
      const source = context ?? usePlayerStore.getState().playbackContext;
      const origin = typeof source === "string" && source.startsWith("radio:vibe:")
        ? "my-wave"
        : source === "likes" || source === "liked"
          ? "favorites"
          : source?.startsWith("playlist:")
            ? "playlist"
            : source?.startsWith("recent")
              ? "recent"
              : source || "single-track";
      diag(`play request: from=${origin} queue=${finalQueue.length} prepare=${Math.round(performance.now() - requestStartedAt)}ms`);
    }
    // A fresh play request can select the same track from another source. The
    // track-ID subscription will not run, so start its new history session here.
    if (store.currentTrack?.id === selectedTrack.id) {
      this.telemetry.startTrack(selectedTrack, usePlayerStore.getState().playbackContext);
    }
    store.setCurrentTrack(selectedTrack, finalIndex);
    store.setPosition(startPositionMs);
    store.setDuration(selectedTrack.durationMs ?? 0);
    store.setStatus("loading", null);

    if (playerRuntime) {
      void playerRuntime.loadAndPlay(selectedTrack, startPositionMs);
    }

    this.maybeExtendQueue(mySession, selectedTrack.id, finalIndex, finalQueue.length);
  }

  public async playShuffled(
    tracks: Track[],
    context?: string | null,
    contextCover?: string | null,
    startIndex?: number,
  ): Promise<void> {
    if (!tracks || tracks.length === 0) return;
    const store = usePlayerStore.getState();
    const seedIndex =
      startIndex !== undefined && startIndex >= 0 && startIndex < tracks.length
        ? startIndex
        : Math.floor(Math.random() * tracks.length);
    const seedTrack = tracks[seedIndex];
    const remaining = [
      ...tracks.slice(0, seedIndex),
      ...tracks.slice(seedIndex + 1),
    ];
    const shuffledRemaining = shuffleArray(remaining);
    const finalQueue = [seedTrack, ...shuffledRemaining];

    this.masterPlaylist = [...tracks];
    this.originalUpcomingQueue = [...remaining];

    store.setShuffle(true);
    if (context !== undefined) {
      store.setPlaybackContext(context);
    }
    if (contextCover !== undefined) {
      store.setPlaybackContextCover(contextCover);
    }

    this.sessionId += 1;
    const mySession = this.sessionId;
    this.radioWaveId = newRadioWaveId();

    store.setQueue(finalQueue);
    if (store.currentTrack?.id === seedTrack.id) {
      this.telemetry.startTrack(seedTrack, usePlayerStore.getState().playbackContext);
    }
    store.setCurrentTrack(seedTrack, 0);
    store.setPosition(0);
    store.setDuration(seedTrack.durationMs ?? 0);
    store.setStatus("loading", null);

    if (playerRuntime) {
      void playerRuntime.loadAndPlay(seedTrack);
    }

    this.maybeExtendQueue(mySession, seedTrack.id, 0, finalQueue.length);
  }

  public async startRadioStation(track: Track): Promise<void> {
    const store = usePlayerStore.getState();
    this.sessionId += 1;
    const mySession = this.sessionId;
    // new station, new wave instance
    this.radioWaveId = newRadioWaveId();
    const waveId = this.radioWaveId;

    store.setPlaybackContext(`radio:${track.id}`);
    // a station never loops back to its first track
    if (store.repeat === "all") store.setRepeat("off");
    store.setPlaybackContextCover(track.coverUrl ?? null);
    store.setQueue([track]);
    this.originalUpcomingQueue = [];

    store.setCurrentTrack(track, 0);
    store.setPosition(0);
    store.setDuration(track.durationMs ?? 0);
    store.setStatus("loading", null);

    if (playerRuntime) {
      void playerRuntime.loadAndPlay(track);
    }

    try {
      const response = await api.getRadio(track.id, { k: 20, wave_id: waveId });
      if (mySession !== this.sessionId) return;
      const additions = response.items
        .map(toClientTrack)
        .filter(item => item.id !== track.id && canRecommend(item))
        .map(item => ({ ...item, recommended: true }));

      if (additions.length > 0) {
        const latestStore = usePlayerStore.getState();
        const updatedQueue = [track, ...additions];
        latestStore.setQueue(updatedQueue);
        if (latestStore.shuffle) {
          const upcoming = additions;
          this.originalUpcomingQueue = [...upcoming];
          const shuffledUpcoming = shuffleArray(upcoming);
          latestStore.setQueue([track, ...shuffledUpcoming]);
        }
        const sample = additions.slice(0, 3).map((t) => `"${t.title}" by ${t.artists || 'Unknown'}`).join(', ');
        log(
          "green",
          "radio",
          `started station for "${track.title}" with ${additions.length} tracks from Radio Wave engine: [${sample}]`,
        );
      }
    } catch (error) {
      log(
        "yellow",
        "radio",
        `radio fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  public pause(): void {
    if (forwarded({ type: "pause" })) return;
    const store = usePlayerStore.getState();
    const wasLoading = store.status === "loading";
    if (wasLoading) {
      playerRuntime?.cancelPendingLoad();
    }
    const audioEl = document.getElementById("liner-audio") as HTMLAudioElement | null;
    if (audioEl && !Number.isNaN(audioEl.currentTime)) {
      store.setPosition(Math.round(audioEl.currentTime * 1000));
    }
    store.setStatus("paused");
    if (playerRuntime && !wasLoading) {
      playerRuntime.pause();
    }
  }

  public resume(): void {
    if (forwarded({ type: "play" })) return;
    const store = usePlayerStore.getState();
    if (playerRuntime) {
      if (
        store.currentTrack &&
        !playerRuntime.hasLoadedSourceFor(store.currentTrack.id)
      ) {
        void playerRuntime.loadAndPlay(store.currentTrack, store.positionMs);
      } else {
        store.setStatus("playing");
        playerRuntime.resume();
      }
    }
  }

  public togglePlayPause(): void {
    if (forwarded({ type: "toggle" })) return;
    const store = usePlayerStore.getState();
    if (store.status === "playing" || store.status === "loading") {
      this.pause();
    } else {
      this.resume();
    }
  }

  public async skipNext(isAutoEnd: boolean = false): Promise<void> {
    if (!isAutoEnd && forwarded({ type: "next" })) return;
    const store = usePlayerStore.getState();
    if (!isAutoEnd && store.currentTrack) {
      // A manually requested Next supersedes any native look-ahead item already
      // handed to Android. Clear it before updating the visible queue cursor.
      playerRuntime?.queueNextNatively(store.currentTrack.id, []);
    }
    const nextIndex = this.computeNextIndex(isAutoEnd);

    if (nextIndex === null && isRadioContext(store.playbackContext) && store.currentTrack) {
      // radio ran dry (refill not back yet / failed earlier): fetch now and carry on
      const lengthBefore = store.queue.length;
      const waitSession = this.sessionId;
      store.setStatus("loading", null);
      if (this.radioAppendTimeout) {
        clearTimeout(this.radioAppendTimeout);
        this.radioAppendTimeout = null;
      }
      await this.appendSimilarTracksForSeed(waitSession, store.currentTrack.id);
      if (waitSession !== this.sessionId) return;
      if (usePlayerStore.getState().queue.length > lengthBefore) {
        await this.skipNext(isAutoEnd);
        return;
      }
    }

    if (nextIndex === null) {
      this.stopPlayback();
      store.setStatus("idle");
      store.setPosition(0);
      store.setDuration(0);
      store.setCurrentTrack(null, -1);
      store.setFullscreen(false);
      return;
    }

    this.sessionId += 1;
    const mySession = this.sessionId;
    const nextTrack = store.queue[nextIndex];
    if (nextTrack) {
      // Optimistic synchronous UI update
      store.setCurrentTrack(nextTrack, nextIndex);
      store.setPosition(0);
      store.setDuration(nextTrack.durationMs ?? 0);
      store.setStatus("loading", null);

      if (playerRuntime) {
        void playerRuntime.loadAndPlay(nextTrack);
      }
      this.preloadNextTrack(usePlayerStore.getState());
      this.maybeExtendQueue(mySession, nextTrack.id, nextIndex, store.queue.length);
    }
  }

  public async skipPrevious(forceTrackChange = false): Promise<void> {
    if (forwarded({ type: "prev", forceTrackChange })) return;
    const store = usePlayerStore.getState();
    if (store.queue.length === 0) return;

    // If playback is > 3 seconds, standard player behavior restarts the track
    if (!forceTrackChange && store.positionMs > 3000) {
      this.seek(0);
      return;
    }

    const prevIndex =
      store.currentIndex > 0
        ? store.currentIndex - 1
        : store.repeat === "all" && !isRadioContext(store.playbackContext)
          ? store.queue.length - 1
          : 0;

    this.sessionId += 1;
    const mySession = this.sessionId;
    const prevTrack = store.queue[prevIndex];
    if (prevTrack) {
      // Optimistic synchronous UI update
      store.setCurrentTrack(prevTrack, prevIndex);
      store.setPosition(0);
      store.setDuration(prevTrack.durationMs ?? 0);
      store.setStatus("loading", null);

      if (playerRuntime) {
        void playerRuntime.loadAndPlay(prevTrack);
      }
      this.maybeExtendQueue(mySession, prevTrack.id, prevIndex, store.queue.length);
    }
  }

  public setVolume(volume: number): void {
    if (forwarded({ type: "volume", volume: Math.min(1, Math.max(0, volume)) })) return;
    usePlayerStore.getState().setVolume(Math.min(1, Math.max(0, volume)));
  }

  public setVolumeSmooth(volume: number): void {
    this.setVolume(volume);
  }

  public setPlaybackRate(rate: number): void {
    if (forwarded({ type: "rate", rate })) return;
    pitchShifter.resumeContext();
    const clampedRate = Math.min(2.0, Math.max(0.5, Number(rate.toFixed(2))));
    const store = usePlayerStore.getState();
    if (store.isPitchLinked) {
      const semitones = Number((12 * Math.log2(clampedRate)).toFixed(1));
      store.setPitchSemitones(semitones);
    }
    store.setPlaybackRate(clampedRate);
  }

  public setPitchSemitones(semitones: number): void {
    if (forwarded({ type: "pitch", semitones })) return;
    pitchShifter.resumeContext();
    const clampedSemitones = Math.min(12, Math.max(-12, Number(semitones.toFixed(1))));
    const store = usePlayerStore.getState();
    if (store.isPitchLinked) {
      const rate = Number(Math.pow(2, clampedSemitones / 12).toFixed(2));
      const clampedRate = Math.min(2.0, Math.max(0.5, rate));
      store.setPlaybackRate(clampedRate);
    }
    store.setPitchSemitones(clampedSemitones);
  }

  public setIsPitchLinked(linked: boolean): void {
    pitchShifter.resumeContext();
    const store = usePlayerStore.getState();
    store.setIsPitchLinked(linked);
    if (linked) {
      const rate = store.playbackRate ?? 1;
      const semitones = Number((12 * Math.log2(rate)).toFixed(1));
      store.setPitchSemitones(semitones);
    }
  }

  public setKeepSpeedAcrossTracks(keep: boolean): void {
    usePlayerStore.getState().setKeepSpeedAcrossTracks(keep);
  }

  public setIsReverbEnabled(enabled: boolean): void {
    pitchShifter.resumeContext();
    usePlayerStore.getState().setIsReverbEnabled(enabled);
  }

  public setReverbLevel(level: number): void {
    pitchShifter.resumeContext();
    usePlayerStore.getState().setReverbLevel(level);
  }

  public setIsEqEnabled(enabled: boolean): void {
    usePlayerStore.getState().setIsEqEnabled(enabled);
    pitchShifter.resumeContext();
  }

  public setEqGains(gains: number[]): void {
    usePlayerStore.getState().setEqGains(gains);
    pitchShifter.resumeContext();
  }

  public saveEqPreset(name: string): void {
    const label = name.trim().substring(0, EQ_PRESET_NAME_MAX);
    if (label.length === 0) return;
    const state = usePlayerStore.getState();
    const index = state.eqCustomPresets.findIndex(item => item.name.toLocaleLowerCase() === label.toLocaleLowerCase());
    const entries = [...state.eqCustomPresets];
    if (index < 0 && entries.length >= EQ_MAX_CUSTOM_PRESETS) return;
    const entry = { id: index < 0 ? crypto.randomUUID() : entries[index].id, name: label, gains: state.eqGains.slice() };
    if (index < 0) entries.push(entry); else entries[index] = entry;
    state.setEqCustomPresets(entries);
  }

  public deleteEqPreset(id: string): void {
    const state = usePlayerStore.getState();
    state.setEqCustomPresets(state.eqCustomPresets.filter(item => item.id !== id));
  }

  public resetSpeedAndPitch(): void {
    usePlayerStore.getState().resetSpeedAndPitch();
  }

  public setRepeat(mode: RepeatMode): void {
    usePlayerStore.getState().setRepeat(mode);
  }

  public setShuffle(enabled: boolean): void {
    const store = usePlayerStore.getState();
    if (store.shuffle === enabled) return;
    store.setShuffle(enabled);

    const { queue, currentIndex } = store;
    if (queue.length > 0 && currentIndex >= 0) {
      const played = queue.slice(0, currentIndex);
      const current = queue[currentIndex];
      const upcoming = queue.slice(currentIndex + 1);

      if (enabled) {
        // everything that hasn't just played goes into the shuffle, including
        // tracks before the current one in the original list
        const pool = (this.masterPlaylist.length > 0 ? this.masterPlaylist : [...played, ...upcoming]).filter(
          (item) => item.id !== current.id,
        );
        this.originalUpcomingQueue = [...upcoming];
        store.setQueue([current, ...shuffleArray(pool)]);
        usePlayerStore.setState({ currentIndex: 0 });
      } else if (this.masterPlaylist.some((item) => item.id === current.id)) {
        // back to the list's own order, carrying on from the current track
        const master = [...this.masterPlaylist];
        store.setQueue(master);
        usePlayerStore.setState({ currentIndex: master.findIndex((item) => item.id === current.id) });
        this.originalUpcomingQueue = [];
      } else {
        const referenceList =
          this.masterPlaylist.length > 0
            ? this.masterPlaylist
            : this.originalUpcomingQueue;
        const unshuffledUpcoming = restoreOriginalRelativeOrder(
          upcoming,
          referenceList,
        );
        store.setQueue([...played, current, ...unshuffledUpcoming]);
        this.originalUpcomingQueue = [];
      }
    }
  }

  public seek(positionMs: number, autoPlay: boolean = false): void {
    if (forwarded({ type: "seek", positionMs })) return;
    const store = usePlayerStore.getState();
    const currentMs = store.positionMs;
    const durationMs = store.durationMs || store.currentTrack?.durationMs || 0;
    const nextMs = Math.round(
      Math.max(0, Math.min(durationMs || positionMs, positionMs)),
    );
    const loaded = store.currentTrack ? playerRuntime?.hasLoadedSourceFor(store.currentTrack.id) : false;
    diag(
      `seek: to ${Math.round(nextMs / 1000)}s (asked ${Math.round(positionMs / 1000)}s, length ${Math.round(durationMs / 1000)}s, ` +
        `status ${store.status}, source ${loaded ? "loaded" : "not loaded -> reload"})`,
    );

    if (nextMs < currentMs - 3000) {
      this.telemetry.recordSeekBackward();
    }

    store.setPosition(nextMs);
    if (playerRuntime) {
      if (
        store.currentTrack &&
        !playerRuntime.hasLoadedSourceFor(store.currentTrack.id)
      ) {
        if (
          playerRuntime.getCurrentTrackId() === store.currentTrack.id &&
          store.status === "loading"
        ) {
          playerRuntime.setPendingSeek(nextMs);
          return;
        }
        if (autoPlay || store.status === "playing") {
          void playerRuntime.loadAndPlay(store.currentTrack, nextMs);
        }
        return;
      }
      playerRuntime.seek(nextMs);
      if (autoPlay && store.status !== "playing") {
        this.resume();
      }
    }
  }

  public seekAndPlay(positionMs: number): void {
    this.seek(positionMs, true);
  }

  public addToQueue(track: Track): void {
    const store = usePlayerStore.getState();
    const queuedTrack = { ...track, queuedByUser: true };
    // User additions belong at the front of upcoming playback, ahead of radio/autoplay items.
    const insertAt = Math.max(0, store.currentIndex + 1);
    const newQueue = [...store.queue.slice(0, insertAt), queuedTrack, ...store.queue.slice(insertAt)];
    store.setQueue(newQueue);
    if (this.masterPlaylist.length > 0) {
      const currentTrack = store.currentTrack;
      const currentAt = currentTrack ? this.masterPlaylist.findIndex(item => item.id === currentTrack.id) : -1;
      this.masterPlaylist.splice(currentAt >= 0 ? currentAt + 1 : this.masterPlaylist.length, 0, queuedTrack);
    }
    if (store.shuffle) {
      this.originalUpcomingQueue.unshift(queuedTrack);
    }
    this.preloadNextTrack(store);
  }

  public playNext(track: Track): void {
    track = { ...track, queuedByUser: true };
    const store = usePlayerStore.getState();
    const currentQueue = store.queue;
    const currentIndex = store.currentIndex;

    if (currentQueue.length === 0) {
      void this.playTrack(track, [track]);
      return;
    }

    const nextQueue = [
      ...currentQueue.slice(0, currentIndex + 1),
      track,
      ...currentQueue.slice(currentIndex + 1),
    ];
    store.setQueue(nextQueue);
    if (this.masterPlaylist.length > 0) {
      const currentTrack = store.currentTrack;
      const masterIdx = currentTrack
        ? this.masterPlaylist.findIndex((t) => t.id === currentTrack.id)
        : -1;
      if (masterIdx >= 0) {
        this.masterPlaylist.splice(masterIdx + 1, 0, track);
      } else {
        this.masterPlaylist.push(track);
      }
    }
    if (store.shuffle) {
      this.originalUpcomingQueue.unshift(track);
    }
    this.preloadNextTrack(store);
  }

  public async stopAndClear(): Promise<void> {
    const reported = this.telemetry.flushCurrentTrack();
    if (this.radioAppendTimeout) {
      clearTimeout(this.radioAppendTimeout);
      this.radioAppendTimeout = null;
    }
    this.radioFetchInFlight = null;
    this.radioWaveId = null;
    this.lyricsAbort?.abort();
    this.lyricsAbort = null;
    this.lyricsLoadToken += 1;
    this.currentLyricsTrackId = null;
    this.masterPlaylist = [];
    this.originalUpcomingQueue = [];
    this.lastPreloadKey = null;
    this.consecutiveAutoSkips = 0;
    playerRuntime?.stop();
    usePlayerStore.getState().resetPlayback();
    useLyricsStore.getState().reset();
    debouncedStorage.flush();
    await reported;
  }

  public clearQueue(): void {
    usePlayerStore.getState().clearQueue();
    this.masterPlaylist = [];
    this.originalUpcomingQueue = [];
  }

  public reorderQueue(fromIndex: number, toIndex: number): void {
    if (forwarded({ type: "reorder", fromIndex, toIndex })) return;
    const store = usePlayerStore.getState();
    const queue = [...store.queue];
    if (
      fromIndex < 0 ||
      fromIndex >= queue.length ||
      toIndex < 0 ||
      toIndex >= queue.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const [movedItem] = queue.splice(fromIndex, 1);
    queue.splice(toIndex, 0, movedItem);

    let newCurrentIndex = store.currentIndex;
    if (store.currentIndex === fromIndex) {
      newCurrentIndex = toIndex;
    } else if (fromIndex < store.currentIndex && toIndex >= store.currentIndex) {
      newCurrentIndex -= 1;
    } else if (fromIndex > store.currentIndex && toIndex <= store.currentIndex) {
      newCurrentIndex += 1;
    }

    store.setQueue(queue);
    if (!store.shuffle) this.masterPlaylist = [...queue];
    else this.originalUpcomingQueue = queue.slice(newCurrentIndex + 1);
    if (newCurrentIndex !== store.currentIndex) {
      store.setCurrentTrack(store.currentTrack, newCurrentIndex);
    }
    this.preloadNextTrack(store);
  }

  public snapshotQueue(): Track[] {
    return [...usePlayerStore.getState().queue];
  }

  private stopPlayback(): void {
    if (playerRuntime) {
      playerRuntime.pause();
    }
  }

  private normalizeQueue(queue: Track[], selected: Track): Track[] {
    if (queue.length === 0) return [{ ...selected, title: cleanTrackTitle(selected.title, selected.artists) }];
    return queue.map((item) => ({
      ...item,
      title: cleanTrackTitle(item.title, item.artists),
      coverUrl: item.coverUrl || selected.coverUrl,
      durationMs: item.durationMs ?? 0,
    }));
  }

  private handlePlaybackError(info: { trackId: string; message: string }): void {
    const store = usePlayerStore.getState();
    if (!store.currentTrack || store.currentTrack.id !== info.trackId) return;

    const track = store.currentTrack;
    const translate = createTranslatorSync(getStoredLocale());
    this.consecutiveAutoSkips += 1;

    if (this.consecutiveAutoSkips > MAX_CONSECUTIVE_AUTO_SKIPS) {
      log(
        "red",
        "playback",
        `${this.consecutiveAutoSkips} consecutive tracks failed to play — stopping instead of skipping further`,
      );
      showToast(translate("player.playback_stopped_too_many_errors"), "error");
      this.consecutiveAutoSkips = 0;
      this.stopPlayback();
      store.setStatus("idle");
      store.setPosition(0);
      store.setDuration(0);
      store.setCurrentTrack(null, -1);
      return;
    }

    console.error("[PlaybackError]", info.trackId, info.message);
    diag(`play "${track.title}": ${info.message}`);
    log("yellow", "playback", `"${track.title}" failed (${info.message}) — skipping to next`);
    showToast(translate("player.track_unavailable_title"), "error", {
      description:
        (track.artists ? `${track.title} — ${track.artists}` : track.title) +
        // Android test builds: show why, so it can be reported from a screenshot
        (isNativeApp() ? `\n${info.message.slice(0, 220)}` : ""),
    });
    void this.skipNext(false);
  }

  private computeNextIndex(isAutoEnd: boolean = false): number | null {
    const store = usePlayerStore.getState();
    const queueSize = store.queue.length;
    if (queueSize === 0 || store.currentIndex < 0) return null;
    if (isAutoEnd && store.repeat === "one") return store.currentIndex;

    if (store.currentIndex + 1 < queueSize) return store.currentIndex + 1;
    // radio never wraps to its first track; skipNext refills it instead
    if (isRadioContext(store.playbackContext)) return null;
    if (store.repeat === "all" || store.repeat === "one") return 0;
    return null;
  }

  /** queue refill trigger: radio refills early (one track left), autoplay-similar on the last track */
  private maybeExtendQueue(
    session: number,
    seedTrackId: string,
    index: number,
    queueLength: number,
  ): void {
    const radio = isRadioContext(usePlayerStore.getState().playbackContext);
    const due = radio ? shouldRefillRadio(queueLength, index) : index === queueLength - 1;
    if (due) this.scheduleAppendSimilarTracks(session, seedTrackId);
  }

  private scheduleAppendSimilarTracks(
    session: number,
    seedTrackId: string,
  ): void {
    if (this.radioAppendTimeout) {
      clearTimeout(this.radioAppendTimeout);
      this.radioAppendTimeout = null;
    }

    this.radioAppendTimeout = setTimeout(() => {
      void this.appendSimilarTracksForSeed(session, seedTrackId);
    }, 400);
  }

  private appendSimilarTracksForSeed(session: number, seedTrackId: string): Promise<void> {
    if (this.radioFetchInFlight) return this.radioFetchInFlight;
    const run = this.fetchAndAppendSimilarTracks(session, seedTrackId).finally(() => {
      if (this.radioFetchInFlight === run) this.radioFetchInFlight = null;
    });
    this.radioFetchInFlight = run;
    return run;
  }

  private async fetchAndAppendSimilarTracks(
    session: number,
    seedTrackId: string,
  ): Promise<void> {
    const currentState = usePlayerStore.getState();
    // radio always continues; plain lists only when "autoplay similar" is on
    const radio = isRadioContext(currentState.playbackContext);
    if (!radio && !currentState.autoplaySimilar) return;
    const startContext = currentState.playbackContext;

    const historyIds = currentState.queue.map((track) => track.id);
    // keep paginating the same wave instance across queue generations
    if (!this.radioWaveId) this.radioWaveId = newRadioWaveId();
    const waveId = this.radioWaveId;

    const custom = radio && startContext ? radioRefill?.(startContext, currentState.queue) : null;
    let items: ApiRadioTrack[] | null = null;
    let customTracks: Track[] | null = null;
    try {
      if (custom) customTracks = await custom;
      else items = (await api.getRadio(seedTrackId, {
        history: historyIds.slice(-20),
        k: 20,
        wave_id: waveId,
      })).items;
    } catch (error) {
      log(
        "yellow",
        "radio",
        `similar tracks fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const state = usePlayerStore.getState();
    // radio: still valid while the same station plays (skipping within it is fine);
    // anything else: only for the exact track session that asked
    if (radio ? state.playbackContext !== startContext : session !== this.sessionId) return;
    if (!radio && !state.autoplaySimilar) return;

    const queuedIds = new Set(state.queue.map((track) => track.id));
    const additions = (customTracks ?? (items ?? []).map(toClientTrack))
      .filter(track => !queuedIds.has(track.id) && canRecommend(track))
      .map(track => ({ ...track, recommended: true }));
    if (additions.length === 0) return;

    const sample = additions.slice(0, 3).map((t) => `"${t.title}" by ${t.artists || 'Unknown'}`).join(', ');
    log(
      "green",
      "radio",
      `appending ${additions.length} tracks from Radio Wave engine (wave=${waveId.slice(0, 8)} history=${historyIds.length}): [${sample}]`,
    );
    state.setQueue([...state.queue, ...additions]);
    // the fresh state: `state` still holds the queue from before the append,
    // so the native look-ahead wouldn't see the new tracks
    this.preloadNextTrack(usePlayerStore.getState());
  }

  private pruneRecommendations(restoring = false): void {
    const state = usePlayerStore.getState();
    const legacyRadioQueue = restoring && isRadioContext(state.playbackContext);
    const shouldRemove = (track: Track) =>
      !track.queuedByUser && (track.recommended || legacyRadioQueue) && !canRecommend(track);
    const upcoming = state.queue.slice(state.currentIndex + 1);
    const excluded = new Set(upcoming.filter(shouldRemove));
    const kept = upcoming.filter(track => !excluded.has(track));
    const removed = new Set(Array.from(excluded, track => track.id));
    const legacy = legacyRadioQueue && kept.some(track => !track.queuedByUser && !track.recommended);
    if (!removed.size && !legacy) return;

    const keepInBackup = (track: Track) => track.queuedByUser || !removed.has(track.id) || track.id === state.currentTrack?.id;
    this.originalUpcomingQueue = this.originalUpcomingQueue.filter(keepInBackup);
    this.masterPlaylist = this.masterPlaylist.filter(keepInBackup);
    const queue = [
      ...state.queue.slice(0, state.currentIndex + 1),
      ...kept.map(track => legacy && !track.queuedByUser && !track.recommended ? { ...track, recommended: true } : track),
    ];
    state.setQueue(queue);
    if (removed.size && state.currentTrack) {
      this.maybeExtendQueue(this.sessionId, state.currentTrack.id, state.currentIndex, queue.length);
    }
  }

  private async syncDiscordPresence(
    _state: PlayerState,
    _trackChanged: boolean = false,
  ): Promise<void> {
  }

  private preloadNextTrack(state: PlayerState): void {
    const queue = state.queue;
    const currentIndex = state.currentIndex;
    let nextTrack: Track | null = null;
    if (currentIndex >= 0 && currentIndex < queue.length - 1) {
      nextTrack = queue[currentIndex + 1];
    } else if (state.repeat === "all" && queue.length > 0 && !isRadioContext(state.playbackContext)) {
      nextTrack = queue[0];
    }

    if (!nextTrack) {
      this.lastPreloadKey = null;
      if (state.currentTrack) playerRuntime?.queueNextNatively(state.currentTrack.id, []);
      return;
    }

    const currentId = state.currentTrack?.id || "none";
    const upcomingKey = this.upcoming(state, NATIVE_QUEUE_AHEAD).map((track) => track.id).join(",");
    const preloadKey = `${currentId}->${upcomingKey}:${state.repeat}`;
    if (this.lastPreloadKey === preloadKey) {
      return;
    }
    this.lastPreloadKey = preloadKey;

    if (nextTrack.coverUrl) {
      void preloadCoverArt(nextTrack.coverUrl);
    }
    preloadTrackArtistAvatars(nextTrack);

    if (!lyricsCache.has(nextTrack.id)) {
      void this.prefetchLyrics(nextTrack.id, lyricsHint(nextTrack));
    }

    void linerDb.putTrack(nextTrack);

    if (playerRuntime) {
      // Android: the native player moves on through the next few by itself
      // (not on repeat-one, which plays the same track again)
      if (state.currentTrack) {
        playerRuntime.queueNextNatively(
          state.currentTrack.id,
          state.repeat === "one" ? [] : this.upcoming(state, NATIVE_QUEUE_AHEAD),
        );
      }
    }
  }

  /** the next `count` tracks of the queue (wrapping on repeat-all, not on radio) */
  private upcoming(state: PlayerState, count: number): Track[] {
    const { queue, currentIndex } = state;
    const out: Track[] = [];
    const wrap = state.repeat === "all" && !isRadioContext(state.playbackContext);
    for (let i = 1; out.length < count && i < queue.length + 1; i++) {
      const at = currentIndex + i;
      if (at < queue.length) out.push(queue[at]);
      else if (wrap) out.push(queue[at % queue.length]);
      else break;
    }
    return out.filter((t) => t.id !== state.currentTrack?.id);
  }

  /** Android: the native player already started the queued next track */
  public handleNativeAdvance(trackId: string, snapshot?: { positionMs: number; durationMs: number; playing: boolean; buffering: boolean; playWhenReady?: boolean }): void {
    const store = usePlayerStore.getState();
    if (store.currentTrack?.id === trackId) {
      if (store.repeat === "one") this.telemetry.onTrackLooped();
      return;
    }
    const expected = this.computeNextIndex(true);
    let index =
      expected !== null && store.queue[expected]?.id === trackId
        ? expected
        : store.queue.findIndex((t, i) => i > store.currentIndex && t.id === trackId);
    // A background session can cross the queue boundary more than once.
    if (index < 0) index = store.queue.findIndex(t => t.id === trackId);
    if (index < 0) return;
    const track = store.queue[index];
    this.telemetry.onTrackCompleted(false);
    this.sessionId += 1;
    const mySession = this.sessionId;
    store.setCurrentTrack(track, index);
    store.setPosition(snapshot?.positionMs ?? 0);
    store.setDuration(normalizeNativeDuration(snapshot?.durationMs ?? 0, track.durationMs ?? 0));
    store.setStatus(snapshot ? (snapshot.buffering ? "loading" : (snapshot.playWhenReady ?? snapshot.playing) ? "playing" : "paused") : "playing", null);
    playerRuntime?.updateMediaSessionMetadata(track);
    this.preloadNextTrack(usePlayerStore.getState());
    this.maybeExtendQueue(mySession, track.id, index, store.queue.length);
  }

  private async prefetchLyrics(trackId: string, hint?: LyricsHint): Promise<void> {
    if (!trackId) return;

    const memory = lyricsCache.get(trackId);
    if (memory && !needsLyricsRefresh(memory, getLyricsCacheSource())) return;
    if (this.inFlightLyricsPrefetches.has(trackId)) {
      return this.inFlightLyricsPrefetches.get(trackId);
    }

    const prefetchPromise = (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const existing = await linerDb.getLyrics(trackId);
        if (existing) {
          if (!needsLyricsRefresh(existing, getLyricsCacheSource())) {
            return;
          }
        }

        let bestCandidate: LyricsCandidate | null = null;
        const providers: {
          provider: string;
          syncLevel: LyricsSyncLevel;
          quality: number;
          candidate: LyricsCandidate;
        }[] = [];
        const controller = new AbortController();
        timeout = setTimeout(() => controller.abort(), 120_000);
        let complete = false;
        let fallback = false;
        for await (const event of api.streamLyrics(trackId, controller.signal, hint)) {
          if (event.type === "provider" && event.status === "found") {
            const candidate = event.candidate;
            if (shouldCacheLyricsCandidate(candidate)) {
              lyricsCache.setProvider(trackId, candidate);
            }
            providers.push({
              provider: candidate.provider,
              syncLevel: candidate.syncLevel,
              quality: candidate.quality.total,
              candidate,
            });
            if (!bestCandidate || isBetterLyricsCandidate(candidate, bestCandidate)) {
              bestCandidate = candidate;
            }
          } else if (event.type === "done") {
            complete = true;
            fallback = event.source === "fallback";
            break;
          }
        }
        clearTimeout(timeout);

        if (bestCandidate && shouldCacheLyricsCandidate(bestCandidate)) {
          lyricsCache.set(trackId, bestCandidate, providers, complete, fallback);
          void linerDb.putLyrics({
            trackId,
            syncLevel: bestCandidate.syncLevel,
            quality: bestCandidate.quality.total,
            activeProvider: bestCandidate.provider,
            availableProviders: providers,
            rawLyrics: bestCandidate.lyrics.content,
            rawFormat: bestCandidate.lyrics.format,
            candidate: bestCandidate,
            sourceApi: getLyricsCacheSource(),
            complete,
            fallback,
            lastCheckedAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      } catch {
      } finally {
        clearTimeout(timeout);
        this.inFlightLyricsPrefetches.delete(trackId);
      }
    })();

    this.inFlightLyricsPrefetches.set(trackId, prefetchPromise);
    return prefetchPromise;
  }

  /** re-read lyrics of the current track, e.g. after the user saved their own */
  public reloadLyrics(): void {
    this.currentLyricsTrackId = null;
    useLyricsStore.getState().setLyricsState({ currentLyricsTrackId: null });
    void this.fetchLyricsForTrack(usePlayerStore.getState().currentTrack);
  }

  private async fetchLyricsForTrack(track: Track | null): Promise<void> {
    const lyricsStore = useLyricsStore.getState();

    if (!track) {
      this.currentLyricsTrackId = null;
      this.lyricsAbort?.abort();
      lyricsStore.reset();
      return;
    }

    const trackId = track.id;
    if (
      this.currentLyricsTrackId === trackId &&
      lyricsStore.currentLyricsTrackId === trackId
    ) {
      return;
    }

    this.currentLyricsTrackId = trackId;
    const token = ++this.lyricsLoadToken;
    this.lyricsAbort?.abort();
    const controller = new AbortController();
    this.lyricsAbort = controller;
    let bestCandidate: LyricsCandidate | null = null;

    // lyrics the user added themselves beat every other source
    const custom = getCustomLyrics(trackId);
    if (custom) {
      const candidate = customLyricsCandidate(custom);
      const parsed = parseRawLyrics(candidate.lyrics.content, candidate.lyrics.format);
      lyricsStore.setLyricsState({
        lyricsLoading: false,
        lyricsError: null,
        rawLyrics: candidate.lyrics.content,
        rawFormat: candidate.lyrics.format,
        braccatoLyrics: parsed.braccatoLyrics,
        syncedLines: parsed.syncedLines,
        plainLyrics: parsed.plainLyrics,
        lyricsQuality: candidate.quality.total,
        currentLyricsTrackId: trackId,
        activeProvider: candidate.provider,
        availableProviders: [
          { provider: candidate.provider, syncLevel: candidate.syncLevel, quality: candidate.quality.total, candidate },
        ],
      });
      return;
    }

    const memoryCached = lyricsCache.get(trackId);
    let cached: CachedLyricsItem | CachedLyricsRecord | null = memoryCached || null;
    if (!cached) {
      try {
        cached = await linerDb.getLyrics(trackId);
      } catch {
        cached = null;
      }
    }
    if (token !== this.lyricsLoadToken || controller.signal.aborted) return;

    if (cached && cached.candidate) {
      bestCandidate = cached.candidate;
      const parsed = parseRawLyrics(
        cached.candidate.lyrics.content,
        cached.candidate.lyrics.format,
      );
      lyricsStore.setLyricsState({
        lyricsLoading: false,
        lyricsError: null,
        rawLyrics: cached.candidate.lyrics.content,
        rawFormat: cached.candidate.lyrics.format,
        braccatoLyrics: parsed.braccatoLyrics,
        syncedLines: parsed.syncedLines,
        plainLyrics: parsed.plainLyrics,
        lyricsQuality: cached.candidate.quality.total,
        currentLyricsTrackId: trackId,
        activeProvider: cached.candidate.provider,
        availableProviders: cached.availableProviders || [
          {
            provider: cached.candidate.provider,
            syncLevel: cached.candidate.syncLevel,
            quality: cached.candidate.quality.total,
            candidate: cached.candidate,
          },
        ],
      });

      const lastChecked = (cached as any).lastCheckedAt || (cached as any).timestamp || 0;
      log("cyan", "lyrics", `cache hit for "${track.title}" (age: ${Math.round((Date.now() - lastChecked) / 1000)}s)`);
      if (!needsLyricsRefresh(cached, getLyricsCacheSource())) {
        return;
      }

    } else {
      lyricsStore.setLyricsState({
        lyricsLoading: true,
        lyricsError: null,
        rawLyrics: null,
        rawFormat: null,
        braccatoLyrics: [],
        syncedLines: [],
        plainLyrics: null,
        lyricsQuality: 0,
        currentLyricsTrackId: trackId,
        activeProvider: null,
        availableProviders: [],
      });
    }

    if (this.inFlightLyricsPrefetches.has(trackId)) {
      try {
        await this.inFlightLyricsPrefetches.get(trackId);
        if (token !== this.lyricsLoadToken || controller.signal.aborted) return;
        const freshCached = lyricsCache.get(trackId) || (await linerDb.getLyrics(trackId));
        if (token !== this.lyricsLoadToken || controller.signal.aborted) return;
        if (freshCached && freshCached.candidate) {
          const parsed = parseRawLyrics(
            freshCached.candidate.lyrics.content,
            freshCached.candidate.lyrics.format,
          );
          lyricsStore.setLyricsState({
            lyricsLoading: false,
            lyricsError: null,
            rawLyrics: freshCached.candidate.lyrics.content,
            rawFormat: freshCached.candidate.lyrics.format,
            braccatoLyrics: parsed.braccatoLyrics,
            syncedLines: parsed.syncedLines,
            plainLyrics: parsed.plainLyrics,
            lyricsQuality: freshCached.candidate.quality.total,
            currentLyricsTrackId: trackId,
            activeProvider: freshCached.candidate.provider,
            availableProviders: freshCached.availableProviders || [],
          });
          bestCandidate = freshCached.candidate;
          if (!needsLyricsRefresh(freshCached, getLyricsCacheSource())) return;
        }
      } catch {}
    }

    log("cyan", "lyrics", `fetching for "${track.title}"`);

    try {
      for await (const event of api.streamLyrics(trackId, controller.signal, lyricsHint(track))) {
        if (token !== this.lyricsLoadToken || controller.signal.aborted) break;

        if (event.type === "provider" && event.status === "found") {
          const candidate = event.candidate;
          const currentStore = useLyricsStore.getState();
          const providerKey = candidate.provider.toLowerCase().trim();
          const previous = currentStore.availableProviders.find(p => p.provider.toLowerCase().trim() === providerKey);
          const suspiciousTiming = hasSuspiciousLrclibTiming(candidate, track.durationMs);
          // Don't replace a previously corrected match when the alternate catalog is temporarily unavailable.
          if (previous && previous.syncLevel !== "plain" && suspiciousTiming &&
              !hasSuspiciousLrclibTiming(previous.candidate, track.durationMs)) continue;
          const option = {
            provider: candidate.provider,
            syncLevel: candidate.syncLevel,
            quality: candidate.quality.total,
            candidate,
          };
          const updatedProviders = [
            ...currentStore.availableProviders.filter(
              (p) => p.provider.toLowerCase().trim() !== providerKey,
            ),
            option,
          ].sort((a, b) => compareLyricsCandidates(a.candidate, b.candidate));

          // cache provider individually if it satisfies provider rules
          if (shouldCacheLyricsCandidate(candidate)) {
            lyricsCache.setProvider(trackId, candidate);
          }

          if (
            !bestCandidate ||
            isBetterLyricsCandidate(candidate, bestCandidate) ||
            (providerKey === bestCandidate.provider.toLowerCase().trim() &&
              candidate.syncLevel !== "plain" && hasSuspiciousLrclibTiming(bestCandidate, track.durationMs) &&
              !suspiciousTiming)
          ) {
            bestCandidate = candidate;

            const parsed = parseRawLyrics(
              candidate.lyrics.content,
              candidate.lyrics.format,
            );
            if (token !== this.lyricsLoadToken || controller.signal.aborted) break;

            useLyricsStore.getState().setLyricsState({
              activeProvider: candidate.provider,
              availableProviders: updatedProviders,
              rawLyrics: candidate.lyrics.content,
              rawFormat: candidate.lyrics.format,
              braccatoLyrics: parsed.braccatoLyrics,
              syncedLines: parsed.syncedLines,
              plainLyrics: parsed.plainLyrics,
              lyricsQuality: candidate.quality.total,
              lyricsLoading: false,
            });
            if (shouldCacheLyricsCandidate(candidate)) {
              lyricsCache.set(trackId, candidate, updatedProviders);
              void linerDb.putLyrics({
                trackId,
                syncLevel: candidate.syncLevel,
                quality: candidate.quality.total,
                activeProvider: candidate.provider,
                availableProviders: updatedProviders,
                rawLyrics: candidate.lyrics.content,
                rawFormat: candidate.lyrics.format,
                candidate,
                sourceApi: getLyricsCacheSource(),
                complete: false,
                lastCheckedAt: Date.now(),
                updatedAt: Date.now(),
              });
            }
            log(
              "green",
              "lyrics",
              `candidate ${candidate.provider} q=${candidate.quality.total} sync=${candidate.syncLevel}`,
            );
          } else {
            useLyricsStore.getState().setLyricsState({
              availableProviders: updatedProviders,
            });
            log(
              "yellow",
              "lyrics",
              `skip worse candidate ${candidate.provider} q=${candidate.quality.total}`,
            );
          }
        } else if (event.type === "provider" && event.status === "error") {
          log(
            "yellow",
            "lyrics",
            `provider ${event.provider} error: ${event.message}`,
          );
        } else if (event.type === "done") {
          if (bestCandidate && shouldCacheLyricsCandidate(bestCandidate)) {
            const currentProviders = useLyricsStore.getState().availableProviders;
            lyricsCache.set(trackId, bestCandidate, currentProviders, true, event.source === "fallback");
            void linerDb.putLyrics({
              trackId,
              syncLevel: bestCandidate.syncLevel,
              quality: bestCandidate.quality.total,
              activeProvider: bestCandidate.provider,
              availableProviders: currentProviders,
              rawLyrics: bestCandidate.lyrics.content,
              rawFormat: bestCandidate.lyrics.format,
              candidate: bestCandidate,
              sourceApi: getLyricsCacheSource(),
              complete: true,
              fallback: event.source === "fallback",
              lastCheckedAt: Date.now(),
              updatedAt: Date.now(),
            });
          }
          log(
            "cyan",
            "lyrics",
            bestCandidate
              ? `done, best=${bestCandidate.provider} q=${bestCandidate.quality.total}`
              : "done, no lyrics found",
          );
          break;
        }
      }
    } catch (error) {
      if (token !== this.lyricsLoadToken || controller.signal.aborted) return;
      log(
        "red",
        "lyrics",
        `stream failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!cached && !bestCandidate) {
        useLyricsStore.getState().setLyricsState({
          lyricsError: "Failed to load lyrics.",
        });
      }
    } finally {
      if (token === this.lyricsLoadToken && !controller.signal.aborted) {
        useLyricsStore.getState().setLyricsState({ lyricsLoading: false });
      }
    }
  }
}

export const playerEngine = new PlayerEngine();

if (typeof window !== "undefined") {
  // saving custom lyrics for the playing track shows them right away
  window.addEventListener(CUSTOM_LYRICS_EVENT, (event) => {
    const trackId = (event as CustomEvent<{ trackId?: string }>).detail?.trackId;
    if (trackId && usePlayerStore.getState().currentTrack?.id === trackId) playerEngine.reloadLyrics();
  });
}
