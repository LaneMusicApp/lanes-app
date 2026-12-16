import type { ApiUserPlaylistItem } from "@/shared/contracts";

// Hyperdrive can return the pre-write SELECT for 60s plus 15s stale revalidation.
// Keep only actual server-returned rows in memory; never fabricate playlist items.
const RECEIPT_TTL_MS = 90_000;
const MAX_PLAYLISTS = 32;
type Receipt = { row: ApiUserPlaylistItem; expiresAt: number };
const receipts = new Map<string, Map<string, Receipt>>();
const keyFor = (owner: string, playlistId: string) => JSON.stringify([owner, playlistId]);

function cleanup(now = Date.now()) {
  for (const [key, entries] of receipts) {
    for (const [id, receipt] of entries) if (receipt.expiresAt <= now) entries.delete(id);
    if (!entries.size) receipts.delete(key);
  }
  while (receipts.size > MAX_PLAYLISTS) {
    const key = receipts.keys().next().value;
    if (key === undefined) break;
    receipts.delete(key);
  }
}

export function isPlaylistWriteReceipt(value: unknown): value is ApiUserPlaylistItem {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<ApiUserPlaylistItem>;
  return typeof row.id === "string" && !!row.id && typeof row.track?.id === "string" &&
    !!row.track.id && typeof row.track.title === "string" &&
    Array.isArray(row.track.artists) && Number.isFinite(row.position);
}

export function rememberPlaylistWriteReceipt(owner: string, playlistId: string, value: unknown): value is ApiUserPlaylistItem {
  if (!isPlaylistWriteReceipt(value)) return false;
  const key = keyFor(owner, playlistId);
  const entries = receipts.get(key) ?? new Map<string, Receipt>();
  entries.set(value.id, { row: value, expiresAt: Date.now() + RECEIPT_TTL_MS });
  receipts.delete(key);
  receipts.set(key, entries);
  cleanup();
  return true;
}

export function mergePlaylistWriteReceipts<T extends { items: ApiUserPlaylistItem[] }>(
  owner: string | null, playlistId: string, response: T,
): T {
  cleanup();
  if (!owner) return response;
  const key = keyFor(owner, playlistId);
  const entries = receipts.get(key);
  if (!entries?.size) return response;
  const rowIds = new Set(response.items.map(item => item.id));
  const trackIds = new Set(response.items.map(item => item.track.id));
  const additions: ApiUserPlaylistItem[] = [];
  for (const [id, { row }] of entries) {
    if (rowIds.has(id) || trackIds.has(row.track.id)) {
      entries.delete(id);
      continue;
    }
    additions.push(row);
    rowIds.add(id);
    trackIds.add(row.track.id);
  }
  if (!entries.size) receipts.delete(key);
  additions.sort((a, b) => a.position - b.position);
  return additions.length ? { ...response, items: [...response.items, ...additions] } : response;
}

export function forgetPlaylistWriteReceipt(owner: string | null, playlistId: string, itemId?: string) {
  if (!owner) return;
  const key = keyFor(owner, playlistId);
  if (itemId === undefined) receipts.delete(key);
  else receipts.get(key)?.delete(itemId);
}
