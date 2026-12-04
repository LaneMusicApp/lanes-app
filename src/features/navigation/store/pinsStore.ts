import { create } from "zustand";
import { getAuthSession, getValidAccessToken } from "@/shared/api/auth-session";
import { LANE_LINK_ORIGIN } from "@/shared/api/baseUrl";

export type PinKind = "playlist" | "album" | "artist";

export interface SidebarPin {
  kind: PinKind;
  id: string;
  title: string;
  imageUrl?: string;
  /** where a click goes, e.g. /artist?id=… */
  href: string;
}

const LEGACY_KEY = "lane_sidebar_pins_v1";
const KEY = "lane_sidebar_pins_v2:";
export const MAX_PINS = 30;

type Stored = { pins: SidebarPin[]; pending?: string };
const local = new Map<string, Stored>();
const syncing = new Set<string>();

function account() {
  const session = getAuthSession();
  if (!session?.user?.id) return null;
  const backend = session.authBackend ?? "liner";
  const id = session.user.id;
  return { backend, id, key: `${backend}:${id}` };
}

function readMine(key: string, legacyId?: string): Stored {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY + key) || "null") as Stored | null;
    if (stored && Array.isArray(stored.pins)) return stored;
    if (local.has(key)) return local.get(key)!;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || "{}")?.[legacyId ?? "guest"];
    if (Array.isArray(legacy)) return { pins: legacy.slice(-MAX_PINS) };
  } catch {}
  return local.get(key) ?? { pins: [] };
}

function writeMine(key: string, record: Stored): void {
  local.set(key, record);
  try {
    localStorage.setItem(KEY + key, JSON.stringify(record));
  } catch {}
}

async function requestPins(target: NonNullable<ReturnType<typeof account>>, payload?: { pins: SidebarPin[]; onlyIfMissing?: true }) {
  const token = await getValidAccessToken();
  if (!token || account()?.key !== target.key) throw new Error("Account changed");
  const response = await fetch(`${LANE_LINK_ORIGIN}/v1/me/sidebar-pins/${target.backend}/${encodeURIComponent(target.id)}`, {
    method: payload ? "PUT" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
    credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("Sidebar pins could not be synchronized");
  const { pins } = await response.json() as { pins: SidebarPin[] | null };
  return pins;
}

async function syncPins() {
  const target = account();
  if (!target || syncing.has(target.key)) return;
  const { key, id } = target;
  syncing.add(key);
  const before = readMine(key, id);
  const unchanged = () => readMine(key, id).pending === before.pending;
  try {
    let pins = await requestPins(target, before.pending ? { pins: before.pins } : undefined);
    if (!unchanged()) return;
    // Keep existing device pins when the account does not yet have a saved list.
    if (pins === null && before.pins.length) {
      if (account()?.key !== key) return;
      pins = await requestPins(target, { pins: before.pins, onlyIfMissing: true });
      if (!unchanged()) return;
    }
    const saved = pins ?? [];
    writeMine(key, { pins: saved });
    if (account()?.key === key) usePinsStore.setState({ pins: saved });
  } catch {
    // Unsent changes stay in local storage and are retried on focus or reconnection.
  } finally {
    syncing.delete(key);
    const pending = readMine(key, id).pending;
    if (account()?.key === key && pending && pending !== before.pending) void syncPins();
  }
}

export const pinKey = (kind: PinKind, id: string) => `${kind}:${id}`;

interface PinsState {
  pins: SidebarPin[];
  reload: () => void;
  isPinned: (kind: PinKind, id: string) => boolean;
  pin: (pin: SidebarPin) => void;
  unpin: (kind: PinKind, id: string) => void;
  toggle: (pin: SidebarPin) => void;
  /** new order after a drag */
  setOrder: (pins: SidebarPin[]) => void;
  /** keep the title / cover fresh when the playlist changes */
  refresh: (kind: PinKind, id: string, patch: Partial<Pick<SidebarPin, "title" | "imageUrl">>) => void;
}

export const usePinsStore = create<PinsState>((set, get) => {
  const commit = (pins: SidebarPin[]) => {
    const target = account();
    writeMine(target?.key ?? "guest", { pins, ...(target ? { pending: crypto.randomUUID() } : {}) });
    set({ pins });
    void syncPins();
  };
  const readCurrent = () => {
    const target = account();
    return readMine(target?.key ?? "guest", target?.id).pins;
  };
  return {
    pins: readCurrent(),
    reload: () => set({ pins: readCurrent() }),
    isPinned: (kind, id) => get().pins.some((p) => p.kind === kind && p.id === id),
    pin: (pin) => {
      if (get().isPinned(pin.kind, pin.id)) return;
      commit([...get().pins, pin].slice(-MAX_PINS));
    },
    unpin: (kind, id) => commit(get().pins.filter((p) => !(p.kind === kind && p.id === id))),
    toggle: (pin) => (get().isPinned(pin.kind, pin.id) ? get().unpin(pin.kind, pin.id) : get().pin(pin)),
    setOrder: (pins) => commit(pins),
    refresh: (kind, id, patch) => {
      const pins = get().pins;
      const i = pins.findIndex((p) => p.kind === kind && p.id === id);
      if (i < 0) return;
      const next = { ...pins[i], ...patch };
      if (next.title === pins[i].title && next.imageUrl === pins[i].imageUrl) return;
      const copy = [...pins];
      copy[i] = next;
      commit(copy);
    },
  };
});

// another account signed in: show its pins
if (typeof window !== "undefined") {
  window.addEventListener("auth:changed", () => {
    usePinsStore.getState().reload();
    void syncPins();
  });
  window.addEventListener("online", syncPins);
  window.addEventListener("focus", syncPins);
  // pins changed in another window of the app (the overlay, a second window)
  window.addEventListener("storage", (e) => {
    if (e.key === KEY + (account()?.key ?? "guest")) usePinsStore.getState().reload();
  });
  void syncPins();
}
