import { androidUpdateAsset, iosUpdateAsset, isTargetUpdate, type MobileUpdate } from "./mobileUpdate";
import { stableVersionCompare, type UpdateChannel } from "./clientPolicy";

export const RELEASE_PAGE = "https://github.com/OryvaMusicApp/oryva-app/releases/latest";
const RELEASE_API = "https://api.github.com/repos/OryvaMusicApp/oryva-app/releases/tags/releases";

/** Do not offer a draft, prerelease, unverified APK, wrong channel or old version. */
export async function findNativeRelease(channel: UpdateChannel, minimum: string): Promise<{ version: string; offer: MobileUpdate } | null> {
  if (channel === "electron") return null;
  const response = await fetch(RELEASE_API, { cache: "no-store", credentials: "omit",
    headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error("Release check failed");
  const release = await response.json() as { tag_name?: string; name?: string; body?: string; draft?: boolean; prerelease?: boolean;
    assets?: Array<{ name?: string; browser_download_url?: string; digest?: string }> };
  const version = (release.name?.match(/\b(\d+\.\d+\.\d+)\b/)?.[1] || release.tag_name || "").replace(/^v/i, "");
  if (release.draft || release.prerelease || !isTargetUpdate(version) || !(stableVersionCompare(version, minimum) >= 0)) return null;
  if (channel === "ios") {
    const offer = iosUpdateAsset(release.body);
    return offer ? { version, offer } : null;
  }
  const names = channel === "android-legacy" ? ["oryva-legacy-latest.apk", "lane-legacy-latest.apk"] : ["oryva-latest.apk", "lane-latest.apk"];
  const apk = release.assets?.find(asset => names.includes(asset.name?.toLowerCase() ?? ""));
  const offer = apk?.browser_download_url ? androidUpdateAsset(apk.browser_download_url, apk.digest) : null;
  return offer ? { version, offer } : null;
}
