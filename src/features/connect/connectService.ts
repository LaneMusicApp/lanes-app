// Lane Connect: like Spotify Connect between the user's own devices.
//
// Exactly one device plays at a time. Every device broadcasts its playback
// state; when another device starts playing, the one that was playing pauses
// and becomes a "remote" for it: its player shows what plays over there and its
// controls (play/pause, next/previous, seek, volume, picking a new track) are
// forwarded there.
//
// Who is "the player" is decided by an epoch: a hybrid logical clock
// (max(wall clock, highest epoch seen + 1)) taken whenever a device starts
// playing on its own or receives a hand-over. A device that is playing only
// yields to a playing device with a newer epoch, so stale or crossing
// messages can't make two devices play at once or bounce playback back and
// forth.
import { create } from "zustand";
import type { Track } from "@/shared/types";
import { isNativeApp } from "@/shared/platform/native";
import { diag } from "@/shared/platform/diag";
import { playerEngine, setRemoteHooks, usePlayerStore, type RemoteAction } from "@/features/player/engine/playerEngine";
import { deriveKeys, open, seal, type ConnectKeys } from "./connectCrypto";
import { openRelay, type Relay } from "./connectTransport";
import { useAuthStore } from "@/features/auth/store/authStore";
import { isLocalTrackId } from "@/shared/media/local/localTracks";
import { receiveThemeSettings, useThemePreferences, type ThemeSettings } from "@/shared/theme/themePreferences";

const DEVICE_ID_KEY = "lane_connect_device_id";
const DEVICE_NAME_KEY = "lane_connect_device_name";
const PRESENCE_TTL_MS = 150_000;
const HEARTBEAT_MS = 25_000;

export type DeviceKind = "phone" | "desktop";

export interface ConnectDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  lastSeen: number;
}

interface WireTrack {
  id: string;
  title: string;
  artists: string;
  coverUrl: string;
  durationMs: number;
  explicit?: boolean;
  album?: { id: string; title: string };
  artistId?: string;
}

interface RemoteState {
  track: WireTrack | null;
  /** Current track followed by the next items, so the remote queue stays visible. */
  queue?: WireTrack[];
  status: "playing" | "paused" | "loading" | "idle";
  positionMs: number;
  at: number;
  volume: number;
  /** when the sender became the player (see the epoch note at the top) */
  epoch?: number;
  /** grows with every state a device sends: relays can deliver out of order */
  seq?: number;
  /** speed and pitch the player uses */
  rate?: number;
  pitch?: number;
}

type Command = RemoteAction | { type: "transfer"; to: string };
type WireCommand =
  | Exclude<Command, { type: "load" }>
  | { type: "load"; queue: WireTrack[]; index: number; context: string | null };

type Message = { clock?: number } & (
  | { t: "hello"; from: ConnectDevice; requestState?: boolean }
  | { t: "theme-settings"; from: ConnectDevice; settings: ThemeSettings }
  | { t: "bye"; from: ConnectDevice }
  /** likes / playlists changed on the sender: refresh the library */
  | { t: "library"; from: ConnectDevice }
  | { t: "state"; from: ConnectDevice; state: RemoteState }
  | { t: "cmd"; from: ConnectDevice; to: string; action: WireCommand }
  | {
      t: "takeover";
      from: ConnectDevice;
      to: string;
      queue: WireTrack[];
      index: number;
      positionMs: number;
      at?: number;
      playing: boolean;
      context: string | null;
    }
);

interface ConnectStore {
  code: string | null;
  online: boolean;
  me: ConnectDevice;
  devices: Record<string, ConnectDevice>;
  /** the device this one mirrors, when playback runs elsewhere */
  followingId: string | null;
  remote: RemoteState | null;
  /** short id of the account channel, to compare between devices */
  fingerprint: string | null;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  if (isNativeApp()) {
    const model = ua.match(/Android [\d.]+; ([^;)]+)/)?.[1]?.replace(/ Build.*$/, "").trim();
    return model && model !== "K" ? `Phone (${model})` : "Phone";
  }
  if (/Windows/i.test(ua)) return "PC (Windows)";
  if (/Mac OS/i.test(ua)) return "Mac";
  if (/Linux/i.test(ua)) return "PC (Linux)";
  return "Computer";
}

function makeMe(): ConnectDevice {
  let id = readStorage(DEVICE_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    writeStorage(DEVICE_ID_KEY, id);
  }
  return {
    id,
    name: readStorage(DEVICE_NAME_KEY) || defaultDeviceName(),
    kind: isNativeApp() ? "phone" : "desktop",
    lastSeen: Date.now(),
  };
}

export const useConnectStore = create<ConnectStore>(() => ({
  code: null,
  online: false,
  me: makeMe(),
  devices: {},
  followingId: null,
  remote: null,
  fingerprint: null,
}));

function toWire(track: Track): WireTrack {
  return {
    id: track.id,
    title: track.title.slice(0, 160),
    artists: track.artists.slice(0, 120),
    // Blob/data artwork cannot be opened by peers and can make ntfy turn
    // the entire state message into an attachment instead of delivering it.
    coverUrl: /^https?:\/\//i.test(track.coverUrl ?? "") && track.coverUrl.length <= 384 ? track.coverUrl : "",
    durationMs: track.durationMs,
    ...(track.explicit ? { explicit: true } : {}),
    ...(track.album ? { album: { id: track.album.id, title: track.album.title.slice(0, 100) } } : {}),
    ...(track.artistId ? { artistId: track.artistId } : {}),
  };
}

function fromWire(track: WireTrack): Track {
  return { ...track, playCount: 0 };
}

let keys: ConnectKeys | null = null;
let relay: Relay | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let unsubscribeStore: (() => void) | null = null;
let lastBroadcast = "";
let lastBroadcastState: RemoteState | null = null;
let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
let savedLocalVolume: number | null = null;
const sliderTimers = new Map<string, ReturnType<typeof setTimeout>>();
let handOverTimer: ReturnType<typeof setTimeout> | null = null;

// ---- epoch (hybrid logical clock) --------------------------------------------
let clock = 0; // highest epoch seen anywhere
let myEpoch = 0; // when this device last became the player

function observe(value: number | undefined): void {
  if (typeof value === "number" && Number.isFinite(value) && value > clock) clock = value;
}

function becomePlayer(): void {
  clock = Math.max(Date.now(), clock + 1);
  myEpoch = clock;
}

/** does a device playing with `epoch` win over this one playing? */
function theyWin(epoch: number | undefined, theirId: string): boolean {
  const e = epoch ?? 0;
  if (e !== myEpoch) return e > myEpoch;
  return theirId > useConnectStore.getState().me.id;
}

function isActive(status: string): boolean {
  return status === "playing" || status === "loading";
}

// ntfy turns messages over 4 KB into file attachments: keep them small
const MAX_SEALED = 3600;

function fitsRelay(message: Message): boolean {
  // AES-GCM appends a 16-byte tag; seal prepends the 12-byte IV and base64 encodes it.
  const bytes = new TextEncoder().encode(JSON.stringify({ ...message, clock })).length;
  return Math.ceil((bytes + 28) / 3) * 4 <= MAX_SEALED - 48; // room for seq and clock digits
}

function fitQueue(build: (queue: WireTrack[]) => Message, queue: WireTrack[], min = 1): Message {
  let q = queue;
  let message = build(q);
  while (q.length > min && !fitsRelay(message)) {
    q = q.slice(0, -1);
    message = build(q);
  }
  return message;
}

/** the queue window from `index` on, as small wire tracks */
function queueWindow(queue: Track[], index: number): WireTrack[] {
  const start = Math.max(0, index);
  return queue.slice(start, start + 8).map(toWire);
}

let stateSeq = 0;
/** newest state seq seen per device */
const lastSeq = new Map<string, number>();
type StateMessage = Extract<Message, { t: "state" }>;
const incomingStates = new Map<string, StateMessage>();
const INCOMING_QUIET_MS = 200;
const INCOMING_MAX_WAIT_MS = 800;
let incomingStateTimer: ReturnType<typeof setTimeout> | null = null;
let incomingBatchStartedAt = 0;
let lastRemoteUpdate = 0;
let lastStateNudge = 0;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

// ntfy rate-limits a chatty client (HTTP 429), after which nothing gets
// through for a while. A track that fails and reloads flips the status many
// times a second, and every flip was its own message: states now go out at
// most once per STATE_MIN_GAP_MS, always the newest one, and a 429 pauses the
// non-essential traffic briefly instead of hammering on.
const STATE_MIN_GAP_MS = 1200;
const RATE_LIMIT_PAUSE_MS = 10_000;
let lastStateSentAt = 0;
let pendingState: Message | null = null;
let pendingStateTimer: ReturnType<typeof setTimeout> | null = null;
let rateLimitedUntil = 0;
let lastSendError = "";

async function send(message: Message): Promise<void> {
  if (!relay || !keys) return;
  const target = relay;
  const encryptionKey = keys.key;
  const now = Date.now();
  if (message.t === "state") {
    if (useConnectStore.getState().followingId) return;
    const wait = Math.max(lastStateSentAt + STATE_MIN_GAP_MS, rateLimitedUntil) - now;
    if (wait > 0) {
      pendingState = message; // the newest state replaces one still waiting
      if (!pendingStateTimer) {
        pendingStateTimer = setTimeout(() => {
          pendingStateTimer = null;
          const next = pendingState;
          pendingState = null;
          if (next) void send(next);
        }, wait);
      }
      return;
    }
    // A newer state can arrive just as the timer becomes runnable. Don't send
    // the queued older snapshot afterwards with a higher sequence number.
    if (pendingStateTimer) clearTimeout(pendingStateTimer);
    pendingStateTimer = null;
    pendingState = null;
    lastStateSentAt = now;
    stateSeq = Math.max(now, stateSeq + 1);
    message = { ...message, state: { ...message.state, seq: stateSeq } };
  } else if (message.t === "hello" && now < rateLimitedUntil) {
    return; // presence: the heartbeat repeats it anyway
  }
  try {
    const text = await seal(encryptionKey, { ...message, clock });
    if (target !== relay || (message.t === "state" && useConnectStore.getState().followingId)) return;
    if (text.length > MAX_SEALED) throw new Error("message exceeds relay limit");
    await target.publish(text);
    if (target !== relay) return;
    lastSendError = "";
  } catch (error) {
    if (target !== relay) return;
    const text = error instanceof Error ? error.message : String(error);
    if (/\b429\b/.test(text)) rateLimitedUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
    // Log once until delivery recovers; changing transport errors are still
    // the same outage, already reported by the relay health check.
    if (!lastSendError && useConnectStore.getState().online) diag(`connect: send failed (${text})`);
    lastSendError = text;
  }
}

function me(): ConnectDevice {
  return { ...useConnectStore.getState().me, lastSeen: Date.now() };
}

function seen(device: ConnectDevice): void {
  if (device.id === useConnectStore.getState().me.id) return;
  useConnectStore.setState((s) => ({ devices: { ...s.devices, [device.id]: { ...device, lastSeen: Date.now() } } }));
}

/** what this device is playing right now (only meaningful when not following) */
function localState(): RemoteState {
  const p = usePlayerStore.getState();
  const queue = queueWindow(p.queue, p.currentIndex);
  return {
    track: p.currentTrack ? toWire(p.currentTrack) : null,
    queue: queue.length ? queue : p.currentTrack ? [toWire(p.currentTrack)] : [],
    status: p.status === "error" ? "paused" : p.status,
    positionMs: p.positionMs,
    at: Date.now(),
    volume: p.volume,
    epoch: myEpoch,
    rate: p.playbackRate ?? 1,
    pitch: p.pitchSemitones ?? 0,
  };
}

function broadcastState(force = false): void {
  if (useConnectStore.getState().followingId) return;
  const state = localState();
  if (!state.track) return;
  // Only real changes go out: track, status, volume, or a seek (the position
  // drifting from where followers would extrapolate it). Followers move the
  // position on their own, so a playing device doesn't need to keep publishing
  // (ntfy rate-limits chatty clients, and dropped messages are what desyncs).
  const queueSignature = (state.queue ?? []).map(track => track.id).join(",");
  const signature = `${state.track.id}|${state.status}|${myEpoch}|${state.rate}|${state.pitch}|${queueSignature}`;
  const prev = lastBroadcastState;
  const volumeChanged = !!prev && Math.abs(prev.volume - state.volume) > 0.005;
  const seeked = !!prev && Math.abs(livePosition(prev) - state.positionMs) > 2500;
  if (!force && signature === lastBroadcast && !volumeChanged && !seeked) return;
  const urgent = force || signature !== lastBroadcast || seeked;
  lastBroadcast = signature;
  lastBroadcastState = state;
  if (broadcastTimer) clearTimeout(broadcastTimer);
  broadcastTimer = null;
  if (urgent) {
    void sendState(state);
  } else {
    // a volume slider fires many times a second: send the last value
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      if (useConnectStore.getState().followingId) return;
      const latest = localState();
      lastBroadcastState = latest;
      void sendState(latest);
    }, 200);
  }
}

function sendState(state: RemoteState): Promise<void> {
  // If even the first queue entry doesn't fit, the separate `track` is enough.
  const queue = state.queue ?? [];
  const message = fitQueue(
    (tracks): Message => ({ t: "state", from: me(), state: { ...state, queue: tracks } }),
    queue, 0,
  );
  return send(message);
}

function onPlayerChange(
  state: { status: string; currentTrack?: Track | null },
  prev: { status: string; currentTrack?: Track | null },
): void {
  // Starting a different track is a new local playback claim even when this
  // player's status was already "playing". Without a fresh epoch the other
  // device can keep playing its previous track in parallel.
  const pickedDifferentTrack = state.currentTrack?.id !== prev.currentTrack?.id;
  if (
    !useConnectStore.getState().followingId &&
    isActive(state.status) &&
    (!isActive(prev.status) || pickedDifferentTrack)
  ) becomePlayer();
  broadcastState();
}

// ---- following another device ---------------------------------------------

function applyRemote(state: RemoteState): void {
  const store = usePlayerStore.getState();
  const track = state.track ? fromWire(state.track) : null;
  if (track) {
    const remoteQueue = state.queue?.length ? state.queue.map(fromWire) : [track];
    const currentAt = remoteQueue.findIndex(item => item.id === track.id);
    const queue = currentAt >= 0
      ? [track, ...remoteQueue.slice(currentAt + 1)]
      : [track, ...remoteQueue];
    const queueChanged = queue.length !== store.queue.length || queue.some((item, index) => item.id !== store.queue[index]?.id);
    if (store.currentTrack?.id !== track.id || store.currentIndex !== 0) {
      store.setQueue(queue);
      store.setCurrentTrack(track, 0);
    } else if (queueChanged) {
      store.setQueue(queue);
    }
  }
  if (!track) return;
  store.setDuration(track.durationMs || store.durationMs);
  store.setStatus(state.status === "idle" ? "paused" : state.status);
  store.setPosition(livePosition(state));
  if (Math.abs(store.volume - state.volume) > 0.001) store.setVolume(state.volume);
  // the mirrored speed / pitch (shown in this device's controls)
  if (typeof state.rate === "number" && state.rate !== store.playbackRate) store.setPlaybackRate(state.rate);
  if (typeof state.pitch === "number" && state.pitch !== store.pitchSemitones) store.setPitchSemitones(state.pitch);
}

// the lyrics view follows the <audio> element; while mirroring another device
// that element is idle here, so make it report the remote position instead
let restoreAudio: (() => void) | null = null;

function virtualizeAudio(on: boolean): void {
  const el = document.getElementById("liner-audio") as HTMLAudioElement | null;
  if (!el) return;
  if (on && !restoreAudio) {
    const names = ["currentTime", "paused"] as const;
    const saved = names.map((n) => [n, Object.getOwnPropertyDescriptor(el, n)] as const);
    Object.defineProperty(el, "currentTime", {
      configurable: true,
      get: () => {
        const r = useConnectStore.getState().remote;
        return r ? livePosition(r) / 1000 : 0;
      },
      set: () => {},
    });
    Object.defineProperty(el, "paused", {
      configurable: true,
      get: () => useConnectStore.getState().remote?.status !== "playing",
    });
    const timer = setInterval(() => el.dispatchEvent(new Event("timeupdate")), 250);
    restoreAudio = () => {
      clearInterval(timer);
      for (const [n, d] of saved) {
        if (d) Object.defineProperty(el, n, d);
        else delete (el as unknown as Record<string, unknown>)[n];
      }
    };
  } else if (!on && restoreAudio) {
    restoreAudio();
    restoreAudio = null;
  }
}

function startTicker(): void {
  if (ticker) return;
  ticker = setInterval(() => {
    const { remote, followingId } = useConnectStore.getState();
    // Recover a lost track update even when the stale snapshot still says "playing".
    const staleAfter = remote?.status === "loading" ? 5000 : HEARTBEAT_MS * 2;
    if (followingId && remote && Date.now() - lastRemoteUpdate > staleAfter && Date.now() - lastStateNudge > Math.max(10_000, staleAfter)) {
      lastStateNudge = Date.now();
      void send({ t: "hello", from: me() });
    }
    if (!followingId || !remote || remote.status !== "playing") return;
    const store = usePlayerStore.getState();
    store.setPosition(livePosition(remote));
  }, 500);
}

function stopTicker(): void {
  if (ticker) clearInterval(ticker);
  ticker = null;
}

function follow(deviceId: string, state: RemoteState): void {
  const wasFollowing = useConnectStore.getState().followingId;
  if (pendingStateTimer) clearTimeout(pendingStateTimer);
  pendingStateTimer = null;
  pendingState = null;
  // mark as following first so the pause below isn't broadcast as our state
  useConnectStore.setState({ followingId: deviceId, remote: state });
  lastRemoteUpdate = Date.now();
  if (!wasFollowing) {
    // this device was the player: go quiet, keep its volume for later
    const store = usePlayerStore.getState();
    savedLocalVolume = store.volume;
    if (store.status === "playing" || store.status === "loading") {
      setRemoteHooks(null, null);
      playerEngine.pause();
      installHooks();
    }
    virtualizeAudio(true);
  }
  applyRemote(state);
  startTicker();
}

function stopFollowing(): void {
  if (!useConnectStore.getState().followingId) return;
  useConnectStore.setState({ followingId: null, remote: null });
  stopTicker();
  virtualizeAudio(false);
  const store = usePlayerStore.getState();
  if (savedLocalVolume !== null) store.setVolume(savedLocalVolume);
  savedLocalVolume = null;
  if (store.status === "playing" || store.status === "loading") store.setStatus("paused");
}

// ---- controls ---------------------------------------------------------------

function intercept(action: RemoteAction): boolean {
  const { followingId, remote } = useConnectStore.getState();
  if (!followingId) return false;
  if (action.type === "load") return forwardLoad(followingId, action);
  if (action.type === "reorder") {
    const upcomingFrom = action.fromIndex - 1;
    const upcomingTo = action.toIndex - 1;
    if (remote?.queue) {
      const queue = [...remote.queue];
      if (upcomingFrom >= 0 && upcomingFrom < queue.length - 1 && upcomingTo >= 0 && upcomingTo < queue.length - 1) {
        const [item] = queue.splice(upcomingFrom + 1, 1);
        queue.splice(upcomingTo + 1, 0, item);
        const next = { ...remote, queue };
        useConnectStore.setState({ remote: next });
        applyRemote(next);
      }
    }
    if (upcomingFrom >= 0 && upcomingTo >= 0) {
      void send({ t: "cmd", from: me(), to: followingId, action: { ...action, fromIndex: upcomingFrom, toIndex: upcomingTo } });
    }
    return true;
  }
  // keep the mirrored UI snappy: apply the obvious part locally right away
  if (remote) {
    let next: RemoteState | null = null;
    if (action.type === "toggle") next = { ...remote, status: remote.status === "playing" ? "paused" : "playing", positionMs: livePosition(remote), at: Date.now() };
    if (action.type === "play") next = { ...remote, status: "playing", positionMs: livePosition(remote), at: Date.now() };
    if (action.type === "pause") next = { ...remote, status: "paused", positionMs: livePosition(remote), at: Date.now() };
    if (action.type === "seek") next = { ...remote, positionMs: action.positionMs, at: Date.now() };
    if (action.type === "volume") next = { ...remote, volume: action.volume };
    if (action.type === "rate") next = { ...remote, positionMs: livePosition(remote), at: Date.now(), rate: action.rate };
    if (action.type === "pitch") next = { ...remote, pitch: action.semitones };
    if (next) {
      useConnectStore.setState({ remote: next });
      applyRemote(next);
    }
  }
  if (action.type === "volume" || action.type === "rate" || action.type === "pitch") {
    // a slider fires many times a second: send the last value
    // one timer per control, so a volume drag doesn't swallow a speed change
    const pending = sliderTimers.get(action.type);
    if (pending) clearTimeout(pending);
    sliderTimers.set(action.type, setTimeout(() => void send({ t: "cmd", from: me(), to: followingId, action }), 180));
    return true;
  }
  void send({ t: "cmd", from: me(), to: followingId, action });
  return true;
}

/** a track picked here while mirroring plays on the device being mirrored */
function forwardLoad(targetId: string, action: Extract<RemoteAction, { type: "load" }>): boolean {
  const track = action.queue[action.index];
  // files added on this device exist only here: play those locally
  if (!track || isLocalTrackId(track.id)) return false;
  const upcoming = queueWindow(action.queue, action.index).filter((t) => !isLocalTrackId(t.id));
  const remote = useConnectStore.getState().remote;
  const optimistic: RemoteState = {
    track: toWire(track),
    status: "loading",
    positionMs: 0,
    at: Date.now(),
    volume: remote?.volume ?? usePlayerStore.getState().volume,
    epoch: remote?.epoch,
  };
  useConnectStore.setState({ remote: optimistic });
  applyRemote(optimistic);
  lastRemoteUpdate = Date.now();
  void send(fitQueue(
    (queue): Message => ({ t: "cmd", from: me(), to: targetId, action: { type: "load", queue, index: 0, context: action.context } }),
    upcoming.length ? upcoming : [toWire(track)],
  ));
  return true;
}

function livePosition(state: RemoteState): number {
  const elapsed = state.status === "playing" ? Math.max(0, Date.now() - state.at) * (state.rate ?? 1) : 0;
  const position = Math.max(0, state.positionMs + elapsed);
  return Math.min(position, state.track?.durationMs || position);
}

/** Live clock for renderers: the mirrored player store updates only twice a second. */
export function getRemotePlaybackClock(): { positionMs: number; playing: boolean; rate: number } | null {
  const { followingId, remote } = useConnectStore.getState();
  if (!followingId || !remote) return null;
  return { positionMs: livePosition(remote), playing: remote.status === "playing", rate: remote.rate ?? 1 };
}

function onLocalPlay(): void {
  // something was started on this device: it becomes the player again
  stopFollowing();
}

function installHooks(): void {
  setRemoteHooks(intercept, onLocalPlay);
}

function runCommand(action: WireCommand): void {
  switch (action.type) {
    case "load": {
      const queue = action.queue.map(fromWire);
      const track = queue[action.index] ?? queue[0];
      if (track) void playerEngine.playTrack(track, queue, action.context, null, queue.indexOf(track));
      break;
    }
    case "reorder":
      {
        const currentIndex = usePlayerStore.getState().currentIndex;
        playerEngine.reorderQueue(currentIndex + 1 + action.fromIndex, currentIndex + 1 + action.toIndex);
      }
      break;
    case "toggle":
      playerEngine.togglePlayPause();
      break;
    case "play":
      playerEngine.resume();
      break;
    case "pause":
      playerEngine.pause();
      break;
    case "next":
      void playerEngine.skipNext(false);
      break;
    case "prev":
      void playerEngine.skipPrevious(action.forceTrackChange === true);
      break;
    case "seek":
      playerEngine.seek(action.positionMs);
      break;
    case "volume":
      playerEngine.setVolume(action.volume);
      break;
    case "rate":
      playerEngine.setPlaybackRate(action.rate);
      break;
    case "pitch":
      playerEngine.setPitchSemitones(action.semitones);
      break;
    case "transfer":
      void handOver(action.to);
      break;
  }
  setTimeout(() => broadcastState(true), 300);
}

/** move playback (queue, position) from this device to another one */
async function handOver(targetId: string): Promise<void> {
  if (useConnectStore.getState().followingId) return;
  const store = usePlayerStore.getState();
  const current = store.currentTrack;
  if (!current) return;
  const audioEl = document.getElementById("liner-audio") as HTMLAudioElement | null;
  const positionMs =
    store.status === "playing" && audioEl && !Number.isNaN(audioEl.currentTime)
      ? Math.round(audioEl.currentTime * 1000)
      : store.positionMs;
  const playing = isActive(store.status);
  const upcoming = queueWindow(store.queue, store.currentIndex).filter((t) => !isLocalTrackId(t.id));
  const at = Date.now();
  const message = fitQueue(
    (queue): Message => ({
      t: "takeover",
      from: me(),
      to: targetId,
      queue,
      index: 0,
      positionMs,
      at,
      playing,
      context: store.playbackContext,
    }),
    upcoming.length ? upcoming : [toWire(current)],
  );
  // Stop here right away and mirror the target, instead of playing on until
  // its first state arrives (that gap is when both devices were playing).
  // epoch 0: the target's real state, with its fresh epoch, replaces this.
  follow(targetId, { track: toWire(current), status: playing ? "loading" : "paused", positionMs, at, volume: store.volume, epoch: 0 });
  await send(message);
  // the target never answered (offline, message lost): stop mirroring a guess
  if (handOverTimer) clearTimeout(handOverTimer);
  handOverTimer = setTimeout(() => {
    handOverTimer = null;
    const { followingId, remote } = useConnectStore.getState();
    if (followingId === targetId && remote?.epoch === 0) stopFollowing();
  }, 15_000);
}

async function takeOver(message: Extract<Message, { t: "takeover" }>): Promise<void> {
  stopFollowing();
  const queue = message.queue.map(fromWire);
  const track = queue[message.index] ?? queue[0];
  if (!track) return;
  becomePlayer();
  // the music kept going while the message travelled; clocks may differ a bit
  const transit = message.playing && message.at ? Math.min(Math.max(0, Date.now() - message.at), 10_000) : 0;
  const positionMs = message.positionMs + transit;
  // Pass the handover position into the load itself. Seeking immediately after
  // playTrack races audio source preparation and can leave the new device at 0.
  await playerEngine.playTrack(track, queue, message.context, null, message.index, false, positionMs);
  if (!message.playing) setTimeout(() => playerEngine.pause(), 400);
  broadcastState(true);
}

// ---- incoming ---------------------------------------------------------------

function queueIncomingState(message: StateMessage): void {
  const seq = message.state.seq ?? 0;
  if (seq && seq <= (lastSeq.get(message.from.id) ?? 0)) return;
  if (seq) lastSeq.set(message.from.id, seq);
  const previous = incomingStates.get(message.from.id);
  if (!seq && previous && message.state.at < previous.state.at) return;
  if (!incomingStates.size) incomingBatchStartedAt = Date.now();
  incomingStates.set(message.from.id, message);
  if (incomingStateTimer) clearTimeout(incomingStateTimer);
  // Relays can replay a burst on reconnect. Paint only the newest snapshot
  // per device, without delaying commands or indefinitely waiting for quiet.
  const remaining = INCOMING_MAX_WAIT_MS - (Date.now() - incomingBatchStartedAt);
  incomingStateTimer = setTimeout(() => {
    incomingStateTimer = null;
    const batch = [...incomingStates.values()].sort((a, b) => (b.state.epoch ?? 0) - (a.state.epoch ?? 0));
    incomingStates.clear();
    for (const latest of batch) applyIncomingState(latest);
  }, Math.max(0, Math.min(INCOMING_QUIET_MS, remaining)));
}

function applyIncomingState(message: StateMessage): void {
  const { followingId, remote } = useConnectStore.getState();
  const local = usePlayerStore.getState();
  const playingHere = !followingId && isActive(local.status);
  const now = Date.now();
  const transit = message.state.status === "playing" ? Math.min(5000, Math.max(0, now - message.state.at)) : 0;
  const theirs = { ...message.state, at: now, positionMs: message.state.positionMs + transit * (message.state.rate ?? 1) };
  if (followingId === message.from.id) {
    lastRemoteUpdate = now;
    useConnectStore.setState({ remote: theirs });
    applyRemote(theirs);
  } else if (isActive(theirs.status)) {
    if (playingHere) {
      if (theyWin(theirs.epoch, message.from.id)) follow(message.from.id, theirs);
      else broadcastState(true);
    } else if (!followingId || (theirs.epoch ?? 0) >= (remote?.epoch ?? 0)) {
      follow(message.from.id, theirs);
    }
  } else if (!playingHere && !followingId && !local.currentTrack && theirs.track) {
    follow(message.from.id, theirs);
  }
}

async function onRelayMessage(text: string): Promise<void> {
  if (!keys) return;
  const generation = connectGeneration;
  const message = await open<Message>(keys.key, text);
  if (generation !== connectGeneration) return;
  if (!message || !message.from || message.from.id === useConnectStore.getState().me.id) return;
  observe(message.clock);
  if (message.t === "state") observe(message.state.epoch);
  seen(message.from);
  const { followingId, me: self } = useConnectStore.getState();

  switch (message.t) {
    case "hello":
      // Old clients omit the field and still expect a reply.
      if (message.requestState !== false) {
        if (!followingId) broadcastState(true);
        sendThemeSettings();
      }
      break;
    case "theme-settings":
      receiveThemeSettings(message.settings);
      break;
    case "library":
      // the server already has the change; give it a moment, then reload
      if (remoteLibraryTimer) clearTimeout(remoteLibraryTimer);
      remoteLibraryTimer = setTimeout(() => {
        remoteLibraryTimer = null;
        window.dispatchEvent(new CustomEvent("library:changed", { detail: { remote: true } }));
      }, 600);
      break;
    case "bye":
      incomingStates.delete(message.from.id);
      if (followingId === message.from.id) stopFollowing();
      useConnectStore.setState((s) => {
        const devices = { ...s.devices };
        delete devices[message.from.id];
        return { devices };
      });
      break;
    case "state":
      queueIncomingState(message);
      break;
    case "cmd":
      if (message.to !== self.id || followingId) break;
      runCommand(message.action);
      break;
    case "takeover":
      if (message.to === self.id) {
        incomingStates.clear();
        void takeOver(message);
      }
      break;
  }
}

// ---- lifecycle ----------------------------------------------------------------

let libraryTimer: ReturnType<typeof setTimeout> | null = null;
function sendThemeSettings(): void {
  const settings = useThemePreferences.getState();
  if (settings.preferenceVersion > 0) void send({ t: "theme-settings", from: me(), settings });
}
let remoteLibraryTimer: ReturnType<typeof setTimeout> | null = null;
function onLibraryChange(): void {
  // several quick likes in a row: one message
  if (libraryTimer) clearTimeout(libraryTimer);
  libraryTimer = setTimeout(() => {
    libraryTimer = null;
    void send({ t: "library", from: me() });
  }, 400);
}

/** devices signed in to the same account find each other on their own */
function accountSecret(): string | null {
  // only the account id: it's the one field every device has from the start
  // (email / username may arrive later or be missing on a restored session)
  const user = useAuthStore.getState().user as { id?: string } | null;
  if (!user?.id) return null;
  return `lane-account:${user.id}`;
}

const MANUAL_CODE_KEY = "lane_connect_code";
let connectGeneration = 0;

function syncOnReconnect(): void {
  if (!relay || syncTimer) return;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if (!useConnectStore.getState().online) return;
    void send({ t: "hello", from: me() });
    broadcastState(true);
    sendThemeSettings();
  }, 300);
}

function onConnectVisible(): void {
  if (document.visibilityState === "visible") syncOnReconnect();
}

/** a code typed on both devices wins over the account channel */
export function manualCode(): string | null {
  return readStorage(MANUAL_CODE_KEY);
}

export async function setManualCode(code: string | null): Promise<void> {
  writeStorage(MANUAL_CODE_KEY, code);
  await startConnect();
}

export async function startConnect(): Promise<void> {
  const manual = manualCode();
  const code = manual ? `lane-code:${manual}` : accountSecret();
  if (relay && useConnectStore.getState().code === code) return;
  stopConnect(false);
  if (typeof crypto === "undefined" || !crypto.subtle) {
    useConnectStore.setState({ code: null, online: false, fingerprint: null, devices: {} });
    diag("connect: unavailable because this page does not have Web Crypto (HTTPS required)");
    return;
  }
  useConnectStore.setState({ code, fingerprint: null });
  if (!code) return;
  const generation = connectGeneration;
  try {
    const derived = await deriveKeys(code);
    if (generation !== connectGeneration) return;
    keys = derived;
  } catch (error) {
    if (generation === connectGeneration) diag(`connect: could not initialize session (${String(error)})`);
    return;
  }
  useConnectStore.setState({ fingerprint: keys.topic.slice(5, 11) });
  relay = openRelay(
    keys.topic,
    (text) => void onRelayMessage(text),
    (online, recovered) => {
      if (generation !== connectGeneration) return;
      const wasOnline = useConnectStore.getState().online;
      if (online !== wasOnline) diag(`connect: relay ${online ? "connected" : "unreachable (all relays)"}`);
      useConnectStore.setState({ online });
      if (online && (!wasOnline || recovered)) syncOnReconnect();
    },
  );
  installHooks();
  // already playing when Connect comes up: this device is the current player
  if (isActive(usePlayerStore.getState().status)) becomePlayer();
  unsubscribeStore = usePlayerStore.subscribe(onPlayerChange);
  window.addEventListener("library:local-change", onLibraryChange);
  window.addEventListener("theme:local-change", sendThemeSettings);
  document.addEventListener("visibilitychange", onConnectVisible);
  heartbeat = setInterval(() => {
    const now = Date.now();
    useConnectStore.setState((s) => ({
      devices: Object.fromEntries(Object.entries(s.devices).filter(([, d]) => now - d.lastSeen < PRESENCE_TTL_MS)),
    }));
    const following = useConnectStore.getState().followingId;
    if (following && !useConnectStore.getState().devices[following]) stopFollowing();
    if (!useConnectStore.getState().followingId && usePlayerStore.getState().currentTrack) broadcastState(true);
    else void send({ t: "hello", from: me(), requestState: false });
  }, HEARTBEAT_MS);
}

export function stopConnect(sayBye = true): void {
  connectGeneration += 1;
  if (sayBye && relay) void send({ t: "bye", from: me() });
  relay?.close();
  relay = null;
  keys = null;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  unsubscribeStore?.();
  unsubscribeStore = null;
  window.removeEventListener("library:local-change", onLibraryChange);
  window.removeEventListener("theme:local-change", sendThemeSettings);
  document.removeEventListener("visibilitychange", onConnectVisible);
  if (libraryTimer) clearTimeout(libraryTimer);
  libraryTimer = null;
  if (remoteLibraryTimer) clearTimeout(remoteLibraryTimer);
  remoteLibraryTimer = null;
  if (broadcastTimer) clearTimeout(broadcastTimer);
  broadcastTimer = null;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  if (pendingStateTimer) clearTimeout(pendingStateTimer);
  pendingStateTimer = null;
  pendingState = null;
  lastStateSentAt = 0;
  rateLimitedUntil = 0;
  lastSendError = "";
  lastSeq.clear();
  if (incomingStateTimer) clearTimeout(incomingStateTimer);
  incomingStateTimer = null;
  incomingStates.clear();
  lastBroadcast = "";
  lastBroadcastState = null;
  stopFollowing();
  setRemoteHooks(null, null);
  useConnectStore.setState({ online: false, devices: {} });
}

export function setDeviceName(name: string): void {
  const clean = name.trim().slice(0, 40);
  writeStorage(DEVICE_NAME_KEY, clean || null);
  useConnectStore.setState((s) => ({ me: { ...s.me, name: clean || defaultDeviceName() } }));
  void send({ t: "hello", from: me() });
}

/** play on `deviceId` from here: either hand our playback over, or ask the
 *  device that's playing to move it */
export function transferTo(deviceId: string): void {
  const { followingId, me: self } = useConnectStore.getState();
  if (deviceId === self.id) {
    if (followingId) void send({ t: "cmd", from: me(), to: followingId, action: { type: "transfer", to: self.id } });
    return;
  }
  if (followingId) {
    void send({ t: "cmd", from: me(), to: followingId, action: { type: "transfer", to: deviceId } });
  } else {
    void handOver(deviceId);
  }
}
