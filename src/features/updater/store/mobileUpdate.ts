import { registerPlugin } from "@capacitor/core";

export const TARGET_UPDATE_VERSION = "2.0.0";
/** Only stable, official Native releases use the migration handoff. */
export const isTargetUpdate = (version: string | undefined) =>
  typeof version === "string" && /^(?:[2-9]|[1-9]\d+)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version);
export type MobileUpdate =
  | { platform: "android"; url: string; sha256: string }
  | { platform: "ios"; url: string };

export const androidInstaller = registerPlugin<{
  prepare(options: { url: string; sha256: string; version: string }): Promise<void>;
  install(): Promise<{ needsPermission?: boolean }>;
  addListener(event: "progress", listener: (event: { percent: number; transferred: number; total: number; bytesPerSecond: number }) => void): Promise<{ remove(): Promise<void> }>;
}>("LaneUpdateInstaller");

export function androidUpdateAsset(url: string, digest?: string): MobileUpdate | null {
  try {
    const parsed = new URL(url);
    const sha256 = digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1];
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.port || parsed.username || parsed.password ||
        !/^\/(?:OryvaMusicApp\/oryva-app|(?:LaneMusicApp|therikky-lk)\/lanes-app)\/releases\/download\/[^/]+\/[^/]+\.apk$/i.test(parsed.pathname) ||
        !sha256) return null;
    return { platform: "android", url, sha256 };
  } catch { return null; }
}

export function iosUpdateAsset(notes?: string): MobileUpdate | null {
  const url = notes?.match(/^LANE_IOS_UPDATE_URL=(https:\/\/[^\s]+)$/m)?.[1];
  if (!url) return null;
  try {
    const p = new URL(url);
    if (p.protocol !== "https:" || p.username || p.password || p.port ||
        !((p.hostname === "testflight.apple.com" && /^\/join\/[a-zA-Z0-9]+\/?$/.test(p.pathname)) ||
        (p.hostname === "apps.apple.com" && /\/id\d+\/?$/.test(p.pathname)))) return null;
    return { platform: "ios", url };
  } catch { return null; }
}
