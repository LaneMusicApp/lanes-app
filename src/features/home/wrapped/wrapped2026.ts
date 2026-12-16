import { api, getAuthSession, mediaUrl } from "@/shared/api";
import type { WrappedSummary } from "@/shared/contracts/history";

export const WRAPPED_RELEASE_AT = Date.parse("2026-12-25T10:00:00Z"); // 13:00 Europe/Moscow
const YEAR = 2026;
const CACHE_PREFIX = "oryva.wrapped.2026.v1.";
const JPEG_PREFIX = "data:image/jpeg;base64,";
const RETRY_MS = 30 * 60_000;
const memory = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
const retryAfter = new Map<string, number>();
export function wrappedOwner(): string | null {
  const account = getAuthSession();
  return account?.authBackend === "hyprr" && account.user?.id ? "hyprr:" + account.user.id : null;
}
export function wrappedReleased(now = Date.now()): boolean { return now >= WRAPPED_RELEASE_AT; }

export function readWrapped(owner: string): string | null {
  const cached = memory.get(owner);
  if (cached) return cached;
  try {
    const saved = localStorage.getItem(CACHE_PREFIX + owner);
    if (saved?.startsWith(JPEG_PREFIX) && saved.length < 1_500_000) {
      memory.set(owner, saved);
      return saved;
    }
  } catch {}
  return null;
}
function writeWrapped(owner: string, image: string) {
  memory.set(owner, image);
  try { localStorage.setItem(CACHE_PREFIX + owner, image); } catch {}
}
async function bitmap(path: string | undefined): Promise<ImageBitmap | null> {
  if (!path || typeof createImageBitmap !== "function") return null;
  try {
    const url = new URL(mediaUrl(path));
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const r = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(6000) });
    if (!r.ok || Number(r.headers.get("content-length")) > 2_000_000) return null;
    const blob = await r.blob();
    if (blob.size > 2_000_000) return null;
    return await createImageBitmap(blob);
  } catch { return null; }
}
function bounded<T>(promise: Promise<T>, fallback: T, ms = 10000): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(result => { clearTimeout(timer); resolve(result); }, () => { clearTimeout(timer); resolve(fallback); });
  });
}
async function artistBitmap(key: string): Promise<ImageBitmap | null> {
  if (!key || key.startsWith("name:")) return null;
  const artist = await bounded<Awaited<ReturnType<typeof api.getArtist>> | null>(api.getArtist(key), null);
  return bitmap(artist?.cover?.url || artist?.geniusImageUrl);
}
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text;
  let points = Array.from(text);
  while (points.length && ctx.measureText(points.join("") + "…").width > width) points.pop();
  return points.join("") + "…";
}
function thumb(ctx: CanvasRenderingContext2D, image: ImageBitmap | null, label: string, x: number, y: number, size: number, circle: boolean) {
  ctx.save();
  ctx.beginPath();
  if (circle) ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  else if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, size, size, 10);
  else ctx.rect(x, y, size, size);
  ctx.clip();
  ctx.fillStyle = "#282023"; ctx.fillRect(x, y, size, size);
  if (image) {
    const crop = Math.min(image.width, image.height);
    ctx.drawImage(image, (image.width-crop)/2, (image.height-crop)/2, crop, crop, x, y, size, size);
  } else {
    ctx.fillStyle = "#f9a49a"; ctx.font = "700 20px system-ui"; ctx.textAlign = "center";
    ctx.fillText(Array.from(label || "♫")[0], x + size / 2, y + size / 2 + 7);
  }
  ctx.restore();
}
async function renderWrapped(summary: WrappedSummary, listener: string): Promise<string> {
  const tracks = summary.topTracks.slice(0, 5);
  const artists = summary.topArtists.slice(0, 5);
  const covers = await Promise.all(tracks.map(track => bitmap(track.track.cover?.url)));
  const portraits: (ImageBitmap | null)[] = [];
  // One bounded batch at a time; don't flood catalog providers before the recap.
  for (let i = 0; i < artists.length; i += 2)
    portraits.push(...await Promise.all(artists.slice(i, i + 2).map(artist => artistBitmap(artist.artist_key))));
  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 1200;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("Cannot render Wrapped");
  try {
    c.fillStyle = "#050505"; c.fillRect(0, 0, 900, 1200);
    const glow = c.createRadialGradient(720, 140, 0, 720, 140, 620);
    glow.addColorStop(0, "#802b26"); glow.addColorStop(.52, "#2a1118"); glow.addColorStop(1, "#050505");
    c.fillStyle = glow; c.fillRect(0, 0, 900, 1200);
    c.textAlign = "left"; c.fillStyle = "#fff"; c.font = "700 28px system-ui";
    c.fillText("ORYVA", 54, 72);
    c.font = "800 64px system-ui"; c.fillText("Wrapped 2026", 54, 156);
    c.font = "500 26px system-ui"; c.fillStyle = "#f0b5ac"; c.fillText(fitText(c, listener, 780), 54, 202);
    c.font = "800 100px system-ui"; c.fillStyle = "#fff";
    c.fillText(Math.round(summary.totalPlayedMs / 60_000).toLocaleString("en-US"), 54, 340);
    c.font = "500 25px system-ui"; c.fillStyle = "#ffb2a7"; c.fillText("MINUTES LISTENED", 58, 380);
    const totals = [["TRACKS", summary.uniqueTracks], ["ARTISTS", summary.uniqueArtists], ["PLAYS", summary.qualifiedPlays]] as const;
    totals.forEach(([label, number], i) => {
      const x = 54 + i * 280;
      c.font = "750 39px system-ui"; c.fillStyle = "#fff"; c.fillText(number.toLocaleString("en-US"), x, 459);
      c.font = "500 19px system-ui"; c.fillStyle = "#c5a6a4"; c.fillText(label, x, 489);
    });
    c.strokeStyle = "#553135"; c.beginPath(); c.moveTo(54, 529); c.lineTo(846, 529); c.stroke();
    c.font = "750 30px system-ui"; c.fillStyle = "#fff"; c.fillText("TOP TRACKS", 54, 578); c.fillText("TOP ARTISTS", 480, 578);
    for (let i = 0; i < 5; i++) {
      const y = 604 + 93*i;
      const t = tracks[i];
      if (t) {
        thumb(c, covers[i], t.track.title ?? "", 54, y, 65, false);
        c.textAlign = "left"; c.font = "700 22px system-ui"; c.fillStyle = "#fff"; c.fillText(fitText(c, t.track.title ?? "—", 323), 132, y + 26);
        c.font = "400 18px system-ui"; c.fillStyle = "#c1a6a6"; c.fillText(fitText(c, (t.track.artists ?? []).map(a => a.name).join(", "), 320), 132, y + 51);
      }
      const a = artists[i];
      if (a) {
        thumb(c, portraits[i], a.name, 480, y, 65, true);
        c.textAlign = "left"; c.font = "700 22px system-ui"; c.fillStyle = "#fff"; c.fillText(fitText(c, a.name, 286), 558, y + 26);
        c.font = "400 18px system-ui"; c.fillStyle = "#c1a6a6"; c.fillText(`${a.plays} plays`, 558, y + 51);
      }
    }
    c.fillStyle = "#a58b8a"; c.font = "500 20px system-ui"; c.fillText("01.01 — 10.12 · 2026", 54, 1150);
    return canvas.toDataURL("image/jpeg", .91);
  } finally { [...covers, ...portraits].forEach(image => image?.close()); }
}

/** Prepare an account-scoped final JPEG before the card is opened. No image
 * request, rendering or API call is performed by the click handler. */
export function prepareWrapped(owner = wrappedOwner()): Promise<string | null> {
  if (!owner || wrappedOwner() !== owner) return Promise.resolve(null);
  const stored = readWrapped(owner);
  if (stored) return Promise.resolve(stored);
  const active = pending.get(owner);
  if (active) return active;
  if (Date.now() < (retryAfter.get(owner) ?? 0)) return Promise.resolve(null);
  const request = (async () => {
    try {
      const user = getAuthSession()?.user;
      const summary = await api.getWrappedSummary(YEAR);
      if (summary.year !== YEAR || !Array.isArray(summary.topTracks) || !Array.isArray(summary.topArtists) ||
          wrappedOwner() !== owner) return null;
      const image = await renderWrapped(summary, user?.displayName || user?.username || "Oryva");
      if (wrappedOwner() !== owner || !image.startsWith(JPEG_PREFIX)) return null;
      writeWrapped(owner, image);
      return image;
    } catch { retryAfter.set(owner, Date.now() + RETRY_MS); return null; }
    finally { pending.delete(owner); }
  })();
  pending.set(owner, request);
  return request;
}
