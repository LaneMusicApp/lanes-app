import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HANDOFF_TIMEOUT_MS, useUpdaterStore } from "./updaterStore";
import { androidUpdateAsset, iosUpdateAsset, isTargetUpdate, androidInstaller } from "./mobileUpdate";

vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({ prepare: vi.fn(async () => {}), install: vi.fn(async () => ({})),
    addListener: vi.fn(async () => ({ remove: vi.fn(async () => {}) })) }),
}));
const store = useUpdaterStore;
let install: ReturnType<typeof vi.fn>;
const setDownloaded = (version: string, releaseNotes?: string) =>
  store.setState({ status: "downloaded", updateInfo: { version, releaseNotes } });
const trusted = "https://github.com/OryvaMusicApp/oryva-app/releases/download/releases/Lane-latest.apk";
const digest = "sha256:" + "a".repeat(64);

beforeEach(() => {
  vi.useFakeTimers();
  install = vi.fn(async () => true);
  Object.defineProperty(window, "linerElectron", { configurable: true, value: { quitAndInstall: install } });
  store.setState({ status: "idle" });
  store.getState().reset();
  vi.clearAllMocks();
});
afterEach(() => {
  store.setState({ status: "idle" });
  store.getState().reset();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "linerElectron");
});

describe("Update handoff", () => {
  it("requires a stable Native release", () => {
    for (const version of ["1.8.20", "1.8.21", "2.0.0-beta.1", "2.0", "02.0.0", undefined]) expect(isTargetUpdate(version)).toBe(false);
    expect(isTargetUpdate("2.0.0")).toBe(true);
    expect(isTargetUpdate("2.0.1")).toBe(true);
    expect(isTargetUpdate("2.1.0")).toBe(true);
  });
  it("waits for explicit confirmation", async () => {
    setDownloaded("2.0.0");
    await store.getState().installUpdate();
    expect(store.getState().handoffStage).toBe("playing");
    store.getState().reset();
    expect(store.getState().status).toBe("installing");
    await store.getState().completeInstallation();
    expect(install).not.toHaveBeenCalled();
    store.getState().completeHandoff();
    expect(store.getState().handoffStage).toBe("ready");
    await vi.advanceTimersByTimeAsync(30000);
    expect(install).not.toHaveBeenCalled();
    await Promise.all([store.getState().completeInstallation(), store.getState().completeInstallation()]);
    expect(install).toHaveBeenCalledTimes(1);
  });
  it("uses the normal flow for other releases", async () => {
    setDownloaded("1.8.21", "LANE_UPDATE_FLAG");
    await store.getState().installUpdate();
    expect(store.getState().handoffStage).toBe("idle");
    expect(install).toHaveBeenCalledTimes(1);
  });
  it("timeout reveals the button without installing", async () => {
    setDownloaded("2.0.0");
    await store.getState().installUpdate();
    await vi.advanceTimersByTimeAsync(HANDOFF_TIMEOUT_MS);
    expect(store.getState().handoffStage).toBe("ready");
    expect(install).not.toHaveBeenCalled();
  });
  it("requires official Android APK URL and release digest", () => {
    expect(androidUpdateAsset(trusted, digest)).toEqual({ platform: "android", url: trusted, sha256: "a".repeat(64) });
    expect(androidUpdateAsset(trusted.replace("OryvaMusicApp/oryva-app", "LaneMusicApp/lanes-app"), digest)).not.toBeNull();
    expect(androidUpdateAsset(trusted)).toBeNull();
    expect(androidUpdateAsset(trusted.replace("github.com", "github.com.evil.test"), digest)).toBeNull();
    expect(androidUpdateAsset(trusted.replace("OryvaMusicApp", "different"), digest)).toBeNull();
    expect(androidUpdateAsset(trusted.replace("https:", "http:"), digest)).toBeNull();
  });
  it("waits until Android verified download resolves, then permission and install remain user initiated", async () => {
    Reflect.deleteProperty(window, "linerElectron");
    const offer = androidUpdateAsset(trusted, digest)!;
    store.getState().offerMobileUpdate(offer, "2.0.1");
    expect(store.getState().updateInfo?.version).toBe("2.0.1");
    expect(store.getState().status).toBe("available");
    await store.getState().startDownload();
    expect(androidInstaller.prepare).toHaveBeenCalledWith({ url: trusted, sha256: "a".repeat(64), version: "2.0.1" });
    expect(store.getState().status).toBe("downloaded");
    await store.getState().installUpdate();
    expect(androidInstaller.install).not.toHaveBeenCalled();
    store.getState().completeHandoff();
    vi.mocked(androidInstaller.install).mockResolvedValueOnce({ needsPermission: true });
    await store.getState().completeInstallation();
    expect(store.getState().handoffMessage).toBe("permission");
    expect(store.getState().handoffStage).toBe("ready");
    await store.getState().completeInstallation();
    expect(androidInstaller.install).toHaveBeenCalledTimes(2);
    store.getState().cancelHandoff();
    expect(store.getState().status).toBe("idle");
  });
  it("does not continue after a failed download", async () => {
    Reflect.deleteProperty(window, "linerElectron");
    vi.mocked(androidInstaller.prepare).mockRejectedValueOnce(new Error("checksum mismatch"));
    store.getState().offerMobileUpdate(androidUpdateAsset(trusted, digest)!);
    await store.getState().startDownload();
    expect(store.getState().status).toBe("error");
    await store.getState().installUpdate();
    expect(store.getState().handoffStage).toBe("idle");
  });
  it("requires an explicit App Store or TestFlight URL for iOS", () => {
    expect(iosUpdateAsset("LANE_IOS_UPDATE_URL=https://testflight.apple.com/join/Abcd1234")?.platform).toBe("ios");
    expect(iosUpdateAsset("LANE_IOS_UPDATE_URL=https://apps.apple.com/us/app/lane/id12345678")?.platform).toBe("ios");
    expect(iosUpdateAsset("LANE_IOS_UPDATE_URL=https://testflight.apple.com.evil.test/join/foo")).toBeNull();
    expect(iosUpdateAsset("LANE_IOS_UPDATE_URL=https://github.com/foo/bar.ipa")).toBeNull();
  });
  it("reports an unavailable desktop installer", async () => {
    install.mockResolvedValue(false);
    setDownloaded("2.0.0");
    await store.getState().installUpdate();
    store.getState().completeHandoff();
    await store.getState().completeInstallation();
    expect(store.getState().status).toBe("error");
  });
});
