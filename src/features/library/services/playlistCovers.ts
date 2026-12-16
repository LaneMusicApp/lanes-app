import { getImportedPlaylistMeta } from "./import/importedPlaylistMeta";
import { diag } from "@/shared/platform/diag";
import { api } from "@/shared/api";
import { LANE_LINK_ORIGIN } from "@/shared/api/baseUrl";
import { canSyncCoverMarker, readCoverMarker, readPlaylistSource, withCoverMarker } from "./playlistCoverMarker";
import yandexMusicCover from "@/assets/branding/yandex-music/playlist-cover.svg?inline";
import spotifyPlaylistCover from "@/assets/branding/spotify-playlist-cover.svg?inline";

export { spotifyPlaylistCover, yandexMusicCover };

const STORAGE_KEY = "lane_playlist_covers_v1";
const MAX_SIDE = 512;
const MIN_SIDE = 24;
const MAX_LOCAL_COVER_LENGTH = 250_000;
const COVER_LOG_PREFIX = "[Oryva][PlaylistCover]";

export function fullSizePlaylistCover(url: string): string {
  // Yandex Music serves the same artwork at different square sizes.
  return url.replace(
    /^(https:\/\/avatars(?:\.mds)?\.yandex\.(?:net|ru)\/get-music-content\/[^?#]+\/)(\d+)x(\d+)(?=[?#]|$)/i,
    (original, prefix: string, width: string, height: string) =>
      width === height && Number(width) < 600 ? `${prefix}600x600` : original,
  );
}

function coverLog(message: string, details?: unknown): void {
  const suffix = details ? ` ${JSON.stringify(details)}` : "";
  diag(`${COVER_LOG_PREFIX} ${message}${suffix}`);
}

function readAll(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/** custom cover, else the original artwork of an imported playlist */
/** covers stored with the playlist on the server (see playlistCoverMarker) */
const serverCovers = new Map<string, string>();

export function rememberServerCover(playlistId: string, coverUrl: string | undefined): void {
  if (coverUrl) serverCovers.set(playlistId, coverUrl);
  else serverCovers.delete(playlistId);
}

export function getPlaylistCover(playlistId: string | null | undefined, description?: string): string | undefined {
  if (!playlistId) return undefined;
  const imported = getImportedPlaylistMeta(playlistId);
  const source = readPlaylistSource(description);
  const cover = readAll()[playlistId] ?? readCoverMarker(description) ?? serverCovers.get(playlistId) ?? imported?.coverUrl;
  return (cover ? fullSizePlaylistCover(cover) : undefined)
    ?? (source === "yandex" ? yandexMusicCover : imported?.source === "spotify" || source === "spotify" ? spotifyPlaylistCover : undefined);
}

export function hasCustomPlaylistCover(playlistId: string | null | undefined): boolean {
  const synced = playlistId ? serverCovers.get(playlistId) : undefined;
  return Boolean(playlistId && (readAll()[playlistId] || synced?.startsWith("data:image/") || isHostedCover(synced)));
}

function isHostedCover(url: string | undefined): boolean {
  return url?.startsWith(`${LANE_LINK_ORIGIN}/v1/playlist-artwork/`) === true;
}

async function compactCover(source: Blob, maxLength: number): Promise<string> {
  let bitmap: ImageBitmap | HTMLImageElement;
  let dispose = () => {};
  try {
    bitmap = await createImageBitmap(source);
    coverLog("decoded with createImageBitmap", { width: bitmap.width, height: bitmap.height });
  } catch {
    // Some browsers/formats cannot use createImageBitmap but can still decode
    // the same local file through a normal object URL.
    const url = URL.createObjectURL(source);
    const image = new Image();
    image.decoding = "async";
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("image decode failed"));
        image.src = url;
      });
      bitmap = image;
      dispose = () => URL.revokeObjectURL(url);
      coverLog("decoded with Image fallback", { width: image.naturalWidth, height: image.naturalHeight });
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  try {
    const width = bitmap instanceof HTMLImageElement ? bitmap.naturalWidth : bitmap.width;
    const height = bitmap instanceof HTMLImageElement ? bitmap.naturalHeight : bitmap.height;
    const crop = Math.min(width, height);
    let side = Math.min(MAX_SIDE, crop);
    let quality = 0.84;
    let result = "";

    while (side >= MIN_SIDE - 1) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = side;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas unavailable");
      // centre crop to a square
      ctx.drawImage(bitmap, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, side, side);
      // WebP gives us substantially more detail at the same payload size on
      // Android. Browsers that do not support it return a PNG data URL, which
      // is still accepted by the cover marker parser.
      result = canvas.toDataURL("image/webp", quality);
      if (result.length <= maxLength || side === MIN_SIDE - 1) break;
      side = Math.max(MIN_SIDE - 1, Math.floor(side * 0.8));
      quality = Math.max(0.7, quality - 0.04);
    }

    coverLog("cover compressed", { side, bytes: result.length });
    if (result.length > maxLength) throw new Error("Cover is too large");
    return result;
  } finally {
    dispose();
    if (typeof ImageBitmap !== "undefined" && bitmap instanceof ImageBitmap) bitmap.close();
  }
}

export async function imageFileToCover(file: File): Promise<string> {
  coverLog("processing selected file", { type: file.type, bytes: file.size });
  return compactCover(file, MAX_LOCAL_COVER_LENGTH);
}

export function getCustomPlaylistCover(playlistId: string | null | undefined): string | undefined {
  return playlistId ? readAll()[playlistId] : undefined;
}

export function setPlaylistCover(playlistId: string, dataUrl: string | null, options?: { notify?: boolean }): void {
  const all = readAll();
  if (dataUrl) all[playlistId] = dataUrl;
  else delete all[playlistId];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    throw new Error("Not enough space to store the cover");
  }
  coverLog("saved cover locally", { playlistId, bytes: dataUrl?.length ?? 0 });
  if (options?.notify !== false) window.dispatchEvent(new Event("library:changed"));
}

const pendingCoverUpdates = new Map<string, Promise<void>>();

export async function syncPlaylistCover(playlistId: string, image: string | null, legacy = false): Promise<void> {
  const previous = pendingCoverUpdates.get(playlistId);
  if (legacy && previous) return previous;
  const update = (async () => {
    await previous?.catch(() => undefined);
    const detail = await api.getUserPlaylist(playlistId);
    const description = detail.playlist.description;
    const existing = readCoverMarker(description);
    if (legacy && (!image || getCustomPlaylistCover(playlistId) !== image || isHostedCover(existing))) return;
    // Check room for the URL before allocating server storage.
    const placeholder = `${LANE_LINK_ORIGIN}/v1/playlist-artwork/${"0".repeat(36)}?v=${"0".repeat(36)}`;
    if (image && !canSyncCoverMarker(description, placeholder)) throw new Error("Playlist description has no room for a cover reference");
    const coverUrl = image ? (await api.savePlaylistArtwork(playlistId, image)).url : undefined;
    const latest = image ? (await api.getUserPlaylist(playlistId)).playlist.description : description;
    if (!canSyncCoverMarker(latest, coverUrl)) throw new Error("Playlist description has no room for a cover reference");
    const next = withCoverMarker(latest, coverUrl);
    if (next !== (latest ?? "")) await api.updatePlaylist(playlistId, { description: next });
    rememberServerCover(playlistId, coverUrl);
    if (!legacy || getCustomPlaylistCover(playlistId) === image) {
      try { setPlaylistCover(playlistId, null, { notify: false }); }
      catch { /* The synchronized copy is already saved. */ }
    }
    if (!image && isHostedCover(existing)) await api.deletePlaylistArtwork(playlistId);
  })();
  pendingCoverUpdates.set(playlistId, update);
  try { await update; }
  finally {
    if (pendingCoverUpdates.get(playlistId) === update) pendingCoverUpdates.delete(playlistId);
  }
}

export function migratePlaylistCover(playlistId: string, syncedCover: string | undefined): Promise<void> | undefined {
  const image = getCustomPlaylistCover(playlistId);
  if (image && !isHostedCover(syncedCover)) return syncPlaylistCover(playlistId, image, true);
}
