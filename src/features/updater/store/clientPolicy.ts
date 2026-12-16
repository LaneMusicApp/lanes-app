import { APP_VERSION } from "@/shared/config/version";
import { nativePlatform } from "@/shared/platform/native";
import { isTargetUpdate } from "./mobileUpdate";

export const POLICY_URL = "https://lane-app.site/v1/client-policy";
export const POLICY_POLL_MS = 15 * 60_000;
export type UpdateChannel = "electron" | "android" | "android-legacy" | "ios";
export type ClientPolicy = {
  schema: 1;
  required: Partial<Record<UpdateChannel, string>>;
  announcement: { id: string; title: string; text: string } | null;
};
export const EMPTY_POLICY: ClientPolicy = { schema: 1, required: {}, announcement: null };

export function stableVersionCompare(a: string, b: string): number {
  const pattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!pattern.test(a) || !pattern.test(b)) return NaN;
  const left = a.split(".").map(Number), right = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (!Number.isSafeInteger(left[i]) || !Number.isSafeInteger(right[i])) return NaN;
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}
export function parseClientPolicy(value: unknown): ClientPolicy | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (data.schema !== 1 || !data.required || typeof data.required !== "object" || Array.isArray(data.required)) return null;
  const required: ClientPolicy["required"] = {};
  for (const [channel, version] of Object.entries(data.required)) {
    if (!["electron", "android", "android-legacy", "ios"].includes(channel) || typeof version !== "string" ||
      !isTargetUpdate(version) || !Number.isFinite(stableVersionCompare(version, version))) return null;
    required[channel as UpdateChannel] = version;
  }
  let announcement: ClientPolicy["announcement"] = null;
  if (data.announcement != null) {
    const a = data.announcement as Record<string, unknown>;
    if (typeof a !== "object" || typeof a.id !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(a.id) ||
      typeof a.title !== "string" || a.title.length > 100 || typeof a.text !== "string" || a.text.length > 500) return null;
    announcement = { id: a.id, title: a.title, text: a.text };
  }
  return { schema: 1, required, announcement };
}
export function updateChannel(): UpdateChannel | null {
  if (typeof window !== "undefined" && window.linerElectron) return "electron";
  const platform = nativePlatform();
  if (platform === "android") return import.meta.env.VITE_LANE_ANDROID_LEGACY === "1" ? "android-legacy" : "android";
  if (platform === "ios") return "ios";
  return null;
}
export function requiredUpdate(policy: ClientPolicy, channel: UpdateChannel | null, version = APP_VERSION): string | null {
  const required = channel && policy.required[channel];
  return required && stableVersionCompare(version, required) < 0 ? required : null;
}
export async function fetchClientPolicy(): Promise<ClientPolicy> {
  const response = await fetch(POLICY_URL, { credentials: "omit", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Policy unavailable");
  const parsed = parseClientPolicy(await response.json());
  if (!parsed) throw new Error("Invalid client policy");
  return parsed;
}
