import { Capacitor, registerPlugin } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { api } from "@/shared/api";
import { LANE_LINK_ORIGIN } from "@/shared/api/baseUrl";
import type { ShareEntityType, ShareSnapshot } from "@/shared/contracts/sharing";
export type { ShareEntityType } from "@/shared/contracts/sharing";
export const SHARE_BASE_URL = LANE_LINK_ORIGIN;

const nativeShare = Capacitor.getPlatform() === "android"
  ? registerPlugin<{ share(input: { title: string; url: string }): Promise<void> }>("LaneShare")
  : undefined;

async function presentShare(title: string, url: string): Promise<"shared" | "copied" | "cancelled"> {
  if (nativeShare) {
    await nativeShare.share({ title, url });
    return "shared";
  }
  if (Capacitor.getPlatform() === "ios") {
    const { activityType } = await Share.share({ title, url });
    return activityType ? "shared" : "cancelled";
  }
  if (navigator.share) {
    try { await navigator.share({ title, url }); return "shared"; }
    catch (error) { if (error instanceof Error && error.name === "AbortError") return "cancelled"; }
  }
  await navigator.clipboard.writeText(url);
  return "copied";
}

export function shareProfileLink(id: string, title: string) {
  return presentShare(title, `${SHARE_BASE_URL}/s/${encodeURIComponent(id)}`);
}

export async function shareEntity(type: ShareEntityType, entityId: string, snapshot: ShareSnapshot): Promise<"shared" | "copied" | "cancelled"> {
  const { url } = await api.createShare({ type, entityId, snapshot });
  return presentShare(snapshot.title, url);
}
