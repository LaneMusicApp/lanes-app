import { app, BrowserWindow, ipcMain, net, safeStorage, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { createHash } from "node:crypto";
import { AuthSessionStore, type AuthApiBases } from "./auth-session-store.js";
import { syncServerTime } from "./crypto.js";
import { isAppUrl, isTrustedSender } from "./ipc-guard.js";

function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return isTrustedSender(event);
}

declare const __LANE_AUTH_API_BASES__: AuthApiBases;

export function registerAuthSessionIpc(): AuthSessionStore {
  const cipher = {
    available: () => safeStorage.isEncryptionAvailable() &&
      (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"),
    encrypt: (plain: string) => safeStorage.encryptString(plain),
    decrypt: (data: Buffer) => safeStorage.decryptString(data),
  };
  const deps = {
    fetch: (url: string, init: RequestInit) => net.fetch(url, init),
    syncClock: (dateHeader: string) => {
      syncServerTime(dateHeader);
    },
  };
  const store = new AuthSessionStore(
    path.join(app.getPath("userData"), "auth", "session.json"),
    cipher,
    deps,
    __LANE_AUTH_API_BASES__,
  );
  const youtubeStores = new Map<string, AuthSessionStore>();
  const youtubeStoreFor = (ownerKey: string): AuthSessionStore => {
    let ownerStore = youtubeStores.get(ownerKey);
    if (!ownerStore) {
      const id = createHash("sha256").update(ownerKey).digest("hex");
      ownerStore = new AuthSessionStore(
        path.join(app.getPath("userData"), "auth", `youtube-session-${id}.json`),
        cipher,
        deps,
      );
      youtubeStores.set(ownerKey, ownerStore);
    }
    return ownerStore;
  };

  store.onChange((session, origin) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      const contents = win.webContents;
      if (contents.id === origin || !isAppUrl(contents.getURL())) continue;
      contents.send("auth:session-changed", session);
    }
  });

  ipcMain.on("auth:get-session", (event) => {
    event.returnValue = fromApp(event) ? store.get() : null;
  });

  ipcMain.handle("auth:set-session", (event, next: unknown) => {
    if (!fromApp(event)) return null;
    return store.set(next, event.sender.id);
  });

  ipcMain.handle(
    "auth:refresh",
    (event, input: { apiBaseUrl?: unknown; refreshToken?: unknown } | undefined) => {
      if (!fromApp(event)) return { outcome: "no_session", session: null };
      const apiBaseUrl = typeof input?.apiBaseUrl === "string" ? input.apiBaseUrl : "";
      const refreshToken = typeof input?.refreshToken === "string" ? input.refreshToken : undefined;
      return store.refresh(apiBaseUrl, refreshToken, event.sender.id);
    },
  );

  ipcMain.on("youtube-auth:get-session", (event, ownerKey: unknown) => {
    event.returnValue = fromApp(event) && typeof ownerKey === "string" && ownerKey.length <= 256
      ? youtubeStoreFor(ownerKey).get() : null;
  });
  ipcMain.handle("youtube-auth:set-session", (event, input: { ownerKey?: unknown; next?: unknown } | undefined) => {
    if (!fromApp(event) || typeof input?.ownerKey !== "string" || input.ownerKey.length > 256) return null;
    return youtubeStoreFor(input.ownerKey).set(input.next);
  });

  return store;
}
