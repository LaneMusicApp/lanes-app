import { create } from "zustand";
import type { UpdateInfo, UpdateDownloadProgress } from "@/../electron/preload";
import { isTargetUpdate, TARGET_UPDATE_VERSION, androidInstaller, type MobileUpdate } from "./mobileUpdate";

export type UpdaterStatus = "idle" | "checking" | "available" | "downloading" | "downloaded" | "installing" | "error";

export interface UpdaterState {
  status: UpdaterStatus;
  updateInfo: UpdateInfo | null;
  isDialogOpen: boolean;
  downloadProgress: UpdateDownloadProgress | null;
  error: string | null;
  dismissedVersion: string | null;
  mobileUpdate: MobileUpdate | null;
  handoffMessage: string | null;
  handoffStage: "idle" | "playing" | "ready" | "launching";
  installRequestInFlight: boolean;

  // actions
  checkForUpdates: () => Promise<void>;
  skipUpdate: () => void;
  openDialog: () => void;
  startDownload: () => Promise<void>;
  installUpdate: () => Promise<void>;
  completeHandoff: () => void;
  completeInstallation: () => Promise<void>;
  offerMobileUpdate: (update: MobileUpdate, version?: string) => void;
  cancelHandoff: () => void;
  reset: () => void;
  initUpdaterListeners: () => () => void;
}

export const HANDOFF_TIMEOUT_MS = 12000;
let handoffTimer: ReturnType<typeof setTimeout> | null = null;
const clearHandoffTimer = () => {
  if (handoffTimer !== null) clearTimeout(handoffTimer);
  handoffTimer = null;
};

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  status: "idle",
  updateInfo: null,
  isDialogOpen: false,
  downloadProgress: null,
  error: null,
  dismissedVersion: null,
  mobileUpdate: null,
  handoffMessage: null,
  handoffStage: "idle",
  installRequestInFlight: false,

  checkForUpdates: async () => {
    if (get().status === "installing") return;
    const electron = window.linerElectron;
    if (!electron?.checkForUpdates) return;

    set({ status: "checking", error: null });
    try {
      const res = await electron.checkForUpdates();
      if (get().status === "installing") return;
      if (res.available && res.version) {
        const info: UpdateInfo = {
          version: res.version,
          releaseNotes: res.releaseNotes,
        };
        const isDismissed = get().dismissedVersion === res.version;
        set({
          status: "available",
          updateInfo: info,
          isDialogOpen: !isDismissed,
          error: null,
          mobileUpdate: null,
          handoffMessage: null,
        });
      } else {
        set({ status: "idle", error: res.error || null });
      }
    } catch (err: any) {
      if (get().status !== "installing") {
        set({ status: "error", error: err?.message || "Failed to check for updates" });
      }
    }
  },

  skipUpdate: () => {
    const version = get().updateInfo?.version ?? null;
    set({ isDialogOpen: false, dismissedVersion: version });
  },

  openDialog: () => {
    if (get().updateInfo) {
      set({ isDialogOpen: true });
    }
  },

  offerMobileUpdate: (update, version = TARGET_UPDATE_VERSION) => {
    if (!isTargetUpdate(version)) return;
    if (["downloading", "downloaded", "installing"].includes(get().status)) return;
    set({ mobileUpdate: update, handoffMessage: null, status: "available", updateInfo: { version },
      isDialogOpen: true, downloadProgress: null, error: null });
  },

  startDownload: async () => {
    if (get().status !== "available") return;
    const mobile = get().mobileUpdate;
    if (mobile) {
      set({ isDialogOpen: false, status: "downloading", error: null });
      let progress: { remove(): Promise<void> } | undefined;
      try {
        if (mobile.platform === "android") {
          progress = await androidInstaller.addListener("progress", downloadProgress => set({ downloadProgress }));
          const version = get().updateInfo?.version;
          if (!version || !isTargetUpdate(version)) throw new Error("Missing verified release version");
          await androidInstaller.prepare({ url: mobile.url, sha256: mobile.sha256, version });
        }
        set({ status: "downloaded", downloadProgress: null });
        if (mobile.platform === "ios") await get().installUpdate();
      } catch (err: any) {
        set({ status: "error", error: err?.message || "Download failed" });
      } finally { await progress?.remove().catch(() => {}); }
      return;
    }

    const electron = window.linerElectron;
    if (!electron?.downloadUpdate) return;

    set({ isDialogOpen: false, status: "downloading", error: null });
    try {
      const res = await electron.downloadUpdate();
      if (!res.success && res.error) {
        set({ status: "error", error: res.error });
      }
    } catch (err: any) {
      set({ status: "error", error: err?.message || "Download failed" });
    }
  },

  installUpdate: async () => {
    const state = get();
    if (state.status !== "downloaded") return;
    if (!state.mobileUpdate && !window.linerElectron?.quitAndInstall) return;

    const requiresHandoff = isTargetUpdate(state.updateInfo?.version);
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
    const stage = requiresHandoff ? (reducedMotion ? "ready" : "playing") : "idle";

    // Lock before the toast's synchronous onDismiss can reset the update.
    set({ status: "installing", handoffStage: stage, isDialogOpen: false });
    if (stage === "playing") {
      clearHandoffTimer();
      // On timeout, continue to the confirmation step without installing.
      handoffTimer = setTimeout(() => get().completeHandoff(), HANDOFF_TIMEOUT_MS);
    } else if (stage === "idle") {
      await get().completeInstallation();
    }
  },

  completeHandoff: () => {
    if (get().status !== "installing" || get().handoffStage !== "playing") return;
    clearHandoffTimer();
    set({ handoffStage: "ready" });
  },

  completeInstallation: async () => {
    const state = get();
    if (state.installRequestInFlight || state.status !== "installing" || (state.handoffStage !== "ready" && state.handoffStage !== "idle")) return;
    const electron = window.linerElectron;
    set({ handoffStage: state.handoffStage === "ready" ? "launching" : "idle", installRequestInFlight: true });
    try {
      if (state.mobileUpdate) {
        if (state.mobileUpdate.platform === "android") {
          const result = await androidInstaller.install();
          set({ handoffStage: "ready", installRequestInFlight: false,
            handoffMessage: result.needsPermission ? "permission" : "installer" });
        } else {
          window.open(state.mobileUpdate.url, "_blank", "noopener,noreferrer");
          set({ handoffStage: "ready", installRequestInFlight: false, handoffMessage: "installer" });
        }
        return;
      }

      // Standard verified updater hands off to the downloaded release.
      if (!electron || !await electron.quitAndInstall()) throw new Error("Installation is not available");
    } catch (err: any) {
      if (state.mobileUpdate) {
        set({ handoffStage: "ready", installRequestInFlight: false, handoffMessage: "error" });
        return;
      }
      set({
        status: "error",
        handoffStage: "idle",
        installRequestInFlight: false,
        error: err?.message || "Installation failed",
      });
    }
  },

  cancelHandoff: () => {
    if (!get().mobileUpdate || get().handoffStage !== "ready") return;
    clearHandoffTimer();
    set({ status: "idle", handoffStage: "idle", installRequestInFlight: false });
    get().reset();
  },

  reset: () => {
    if (get().status === "installing") return;
    clearHandoffTimer();
    set({
      status: "idle",
      mobileUpdate: null,
      handoffMessage: null,
      handoffStage: "idle",
      installRequestInFlight: false,
      updateInfo: null,
      isDialogOpen: false,
      downloadProgress: null,
      error: null,
    });
  },

  initUpdaterListeners: () => {
    const electron = window.linerElectron;
    if (!electron) return () => {};

    const unsubAvailable = electron.onUpdateAvailable?.((info) => {
      if (get().status === "installing") return;
      const isDismissed = get().dismissedVersion === info.version;
      set({
        status: "available",
        updateInfo: info,
        isDialogOpen: !isDismissed,
        error: null,
      });
    });

    const unsubProgress = electron.onUpdateDownloadProgress?.((progress) => {
      if (get().status === "installing") return;
      set({
        status: "downloading",
        downloadProgress: progress,
      });
    });

    const unsubDownloaded = electron.onUpdateDownloaded?.((info) => {
      if (get().status === "installing") return;
      set({
        status: "downloaded",
        updateInfo: {
          ...(get().updateInfo?.version === info.version ? get().updateInfo : {}),
          version: info.version,
        },
      });
    });

    const unsubError = electron.onUpdateError?.((err) => {
      clearHandoffTimer();
      set({
        status: "error",
        handoffStage: "idle",
        installRequestInFlight: false,
        error: err.message,
      });
    });

    return () => {
      unsubAvailable?.();
      unsubProgress?.();
      unsubDownloaded?.();
      unsubError?.();
    };
  },
}));
