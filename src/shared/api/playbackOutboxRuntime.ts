import { api } from "./api";
import { getAuthSession } from "./auth-session";
import { PlaybackOutbox } from "./playbackOutbox";
import { log } from "@/shared/utils/logger";

// Backend is part of the identity: IDs from the two account services must never mix.
export function playbackOwner(): string | null {
  const session = getAuthSession();
  return session?.user?.id ? `${session.authBackend ?? "liner"}:${session.user.id}` : null;
}

let outbox: PlaybackOutbox | undefined;
export function getPlaybackOutbox(): PlaybackOutbox {
  if (!outbox) {
    // Resolve localStorage inside each method: some WebViews restrict access.
    outbox = new PlaybackOutbox({
      owner: playbackOwner,
      storage: {
        get length() { return localStorage.length; },
        key: (i) => localStorage.key(i),
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key, value),
        removeItem: (key) => localStorage.removeItem(key),
      },
      send: (event, owner) => {
        if (owner.startsWith("hyprr:")) return api.recordPlaybackEvent(event, owner);
        // Keep the unchanged legacy endpoint's wire format.
        const { listenedAt: _originalTimestamp, ...legacyPayload } = event;
        return api.recordPlaybackEvent(legacyPayload, owner);
      },
      online: () => typeof navigator === "undefined" || navigator.onLine !== false,
      onError: (error) => log("yellow", "telemetry", `playback outbox: ${error instanceof Error ? error.message : String(error)}`),
    });
  }
  return outbox;
}

export function startPlaybackOutbox(): () => void {
  if (typeof window === "undefined") return () => {};
  const queue = getPlaybackOutbox();
  const wake = () => queue.wake();
  const foreground = () => {
    if (document.visibilityState === "visible") wake();
  };
  window.addEventListener("online", wake);
  window.addEventListener("auth:changed", wake);
  document.addEventListener("visibilitychange", foreground);
  queue.wake();
  return () => {
    window.removeEventListener("online", wake);
    window.removeEventListener("auth:changed", wake);
    document.removeEventListener("visibilitychange", foreground);
  };
}
