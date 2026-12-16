// Explicit operator-controlled rollout. Do not block users before the signed
// release is published and verified on each channel. Missing/invalid config
// always yields an unlocked policy. Data is public, never contains secrets.
const EMPTY = { schema: 1, required: {}, announcement: null };
export function clientPolicy(raw) {
  try {
    if (!raw) return EMPTY;
    const data = JSON.parse(raw);
    if (!data || data.schema !== 1 || !data.required || typeof data.required !== "object" || Array.isArray(data.required)) return EMPTY;
    const required = {};
    for (const [key, version] of Object.entries(data.required)) {
      if (!["electron","android","android-legacy","ios"].includes(key) ||
        typeof version !== "string" || !/^(?:[2-9]|[1-9]\d+)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version) ||
        !version.split(".").every(part => Number.isSafeInteger(Number(part)))) return EMPTY;
      required[key] = version;
    }
    const a = data.announcement;
    if (a != null && (typeof a !== "object" || typeof a.id !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(a.id) ||
      typeof a.title !== "string" || a.title.length > 100 || typeof a.text !== "string" || a.text.length > 500)) return EMPTY;
    return { schema: 1, required, announcement: a ? { id: a.id, title: a.title, text: a.text } : null };
  } catch { return EMPTY; }
}
