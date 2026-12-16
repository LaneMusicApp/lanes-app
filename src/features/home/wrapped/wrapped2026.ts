import { api, getAuthSession, mediaUrl } from "@/shared/api";
import type { WrappedSummary } from "@/shared/contracts/history";
import { getStoredLocale, type Locale } from "@/languages/locale";
import { createTranslatorSync } from "@/languages/translator";
import { rankWrappedArtists } from "./artistRanking";
import logo from "@/assets/logo.svg";

export const WRAPPED_RELEASE_AT = Date.parse("2026-12-25T10:00:00Z"); // 13:00 Europe/Moscow
export const WRAPPED_PREVIEW = import.meta.env.VITE_ORYVA_WRAPPED_PREVIEW === "1";
const YEAR = 2026;
// Version and locale are part of the key: never reuse old English or duplicate-artist JPEGs.
const CACHE_PREFIX = "oryva.wrapped.2026.v2.";
const CACHE_TTL = 6 * 60 * 60_000;
const JPEG_PREFIX = "data:image/jpeg;base64,";
const RETRY_MS = 30 * 60_000;
type CachedRecap = { image: string; expiresAt: number };
const memory = new Map<string, CachedRecap>();
const pending = new Map<string, Promise<string | null>>();
const retryAfter = new Map<string, number>();
export function wrappedOwner(): string | null {
  const account = getAuthSession();
  return account?.authBackend === "hyprr" && account.user?.id ? "hyprr:" + account.user.id : null;
}
/** Only a separately compiled test APK may override the release date. */
export function wrappedReleased(now = Date.now(), preview = WRAPPED_PREVIEW): boolean {
  return preview || now >= WRAPPED_RELEASE_AT;
}

const cacheKey = (owner: string, locale: Locale) => locale + "." + owner;
export function readWrapped(owner: string, locale: Locale = getStoredLocale()): string | null {
  const key = cacheKey(owner, locale);
  const cached = memory.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.image;
  memory.delete(key);
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw || raw.length >= 1_500_000) return null;
    const saved = JSON.parse(raw) as CachedRecap;
    if (saved.image?.startsWith(JPEG_PREFIX) && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()) {
      memory.set(key, saved);
      return saved.image;
    }
  } catch {}
  return null;
}
function writeWrapped(owner: string, locale: Locale, image: string) {
  const key = cacheKey(owner, locale);
  const recap = { image, expiresAt: Date.now() + CACHE_TTL };
  memory.set(key, recap);
  try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(recap)); } catch {}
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
const pngLogo = () => bounded(new Promise<HTMLImageElement | null>(resolve => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = logo;
}), null, 1500);

function roundedPanel(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, fill: string) {
  c.beginPath();
  if (typeof c.roundRect === "function") c.roundRect(x, y, w, h, radius);
  else c.rect(x, y, w, h);
  c.fillStyle = fill; c.fill();
}
function text(c: CanvasRenderingContext2D, value: string, x: number, y: number, font: string, color: string, width: number) {
  c.font = font; c.fillStyle = color; c.textAlign = "left";
  c.fillText(fitText(c, value, width), x, y);
}

export async function renderWrapped(summary: WrappedSummary, listener: string, locale: Locale, demo = false): Promise<string> {
  const t = createTranslatorSync(locale);
  const fmt = new Intl.NumberFormat(locale === "ru-x-flip" ? "ru" : locale);
  const n = (value: number) => fmt.format(Math.max(0, Math.round(Number(value) || 0)));
  const tracks = [...summary.topTracks].sort((a,b) => b.plays - a.plays || b.ms - a.ms).slice(0, 5);
  const artists = rankWrappedArtists(summary.topArtists).slice(0, 5);
  const estimated = summary.artistIdentityVersion !== 2 || artists.some(artist => artist.estimated);
  const [covers, mark] = await Promise.all([
    Promise.all(tracks.map(track => bitmap(track.track.cover?.url))),
    pngLogo(),
  ]);
  const portraits: (ImageBitmap | null)[] = [];
  for (let i = 0; i < artists.length; i += 2)
    portraits.push(...await Promise.all(artists.slice(i, i + 2).map(artist => artistBitmap(artist.artist_key))));
  const canvas = document.createElement("canvas");
  const width = 900, panelX = 38, panelW = 824, rowH = 94;
  const panelH = (length: number) => 92 + Math.max(1, length) * rowH + 18;
  const trackY = 548, artistY = trackY + panelH(tracks.length) + 22;
  const footerY = artistY + panelH(artists.length) + 54;
  canvas.width = width; canvas.height = footerY + 45;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("Cannot render Wrapped");
  try {
    c.fillStyle = "#0a080e"; c.fillRect(0, 0, canvas.width, canvas.height);
    const bg = c.createLinearGradient(0, 0, 0, 680);
    bg.addColorStop(0, "#211325"); bg.addColorStop(.52, "#1c101d"); bg.addColorStop(1, "#0a080e");
    c.fillStyle = bg; c.fillRect(0, 0, width, canvas.height);
    const glow = c.createRadialGradient(790, 105, 8, 790, 105, 510);
    glow.addColorStop(0, "#ce605e"); glow.addColorStop(.35, "#783148"); glow.addColorStop(1, "rgba(45,15,37,0)");
    c.fillStyle = glow; c.fillRect(0, 0, width, 610);

    // Flowing arcs echo Oryva's emblem, without obscuring the data.
    c.save(); c.beginPath(); c.rect(540, 0, 360, 340); c.clip();
    for (let i = 0; i < 6; i++) {
      const line = c.createLinearGradient(540, 0, 900, 370);
      line.addColorStop(0, "rgba(255,235,219,.1)");
      line.addColorStop(.55, "rgba(255,188,153,.7)");
      line.addColorStop(1, "rgba(236,120,125,0)");
      c.beginPath(); c.ellipse(822, 115, 150+i*31, 78+i*25, -.58, 0, Math.PI*2);
      c.strokeStyle = line; c.lineWidth = i === 2 ? 8 : 3; c.stroke();
    }
    c.restore();
    if (mark) {
      const h = 43, w = h * mark.naturalWidth / mark.naturalHeight;
      c.drawImage(mark, 51, 42, w, h);
    }
    text(c, "ORYVA", mark ? 114 : 51, 76, "750 30px system-ui", "#fff", 280);
    text(c, "Wrapped 2026", 50, 163, "800 63px system-ui", "#fff", 800);
    text(c, demo ? t("wrapped.demo") : listener, 54, 211, "550 29px system-ui", "#f7b6ba", 790);
    text(c, n(summary.totalPlayedMs / 60_000), 48, 350, "800 112px system-ui", "#fff", 810);
    text(c, t("wrapped.minutes"), 55, 394, "600 31px system-ui", "#ffc9bd", 790);

    roundedPanel(c, panelX, 422, panelW, 105, 26, "#ffffff0b");
    const totals = [
      [t("wrapped.tracks"), n(summary.uniqueTracks)],
      [t("wrapped.artists"), (estimated ? "≈" : "") + n(summary.uniqueArtists)],
      [t("wrapped.plays"), n(summary.qualifiedPlays)],
    ];
    totals.forEach(([label, number], i) => {
      const x = 60 + i * 270;
      text(c, number, x, 477, "760 39px system-ui", "#fff", 245);
      text(c, label, x, 505, "500 22px system-ui", "#c5b7c8", 245);
    });
    const panel = (y: number, title: string, count: number) => {
      roundedPanel(c, panelX, y, panelW, panelH(count), 29, "#17131d");
      text(c, title, 65, y+57, "740 35px system-ui", "#f8f2f8", 740);
      if (count === 0) text(c, "—", 65, y+124, "500 30px system-ui", "#c5b7c8", 740);
    };
    panel(trackY, t("wrapped.top_tracks"), tracks.length);
    panel(artistY, t("wrapped.top_artists"), artists.length);
    const drawRow = (y: number, i: number, image: ImageBitmap | null, title: string, subtitle: string, circle: boolean) => {
      text(c, String(i+1).padStart(2, "0"), 63, y+39, "600 23px system-ui", "#d098a6", 36);
      thumb(c, image, title, 111, y, 72, circle);
      text(c, title, 203, y+28, "700 30px system-ui", "#fff", 620);
      text(c, subtitle, 203, y+61, "500 23px system-ui", "#c5b7c8", 620);
    };
    tracks.forEach((track, i) => {
      const artists = (track.track.artists ?? []).map(a => a.name).join(", ");
      drawRow(trackY+90+i*rowH, i, covers[i], track.track.title ?? "—",
        [t("wrapped.play_count", { count: n(track.plays) }), artists].filter(Boolean).join(" · "), false);
    });
    artists.forEach((artist, i) => {
      drawRow(artistY+90+i*rowH, i, portraits[i], artist.name,
        t("wrapped.play_count", { count: (artist.estimated ? "≈" : "") + n(artist.plays) }), true);
    });
    text(c, "01.01 — 10.12 · 2026", 49, footerY, "500 25px system-ui", "#b9a9ba", 490);
    if (estimated) {
      c.textAlign = "right"; c.font = "500 23px system-ui"; c.fillStyle = "#b9a9ba";
      c.fillText(fitText(c, t("wrapped.estimated"), 330), 850, footerY);
    }
    return canvas.toDataURL("image/jpeg", .91);
  } finally { [...covers, ...portraits].forEach(image => image?.close()); }
}

/** Synthetic, visibly marked preview; never cached under an account or used in release. */
export function renderWrappedDemo(locale: Locale = getStoredLocale()): Promise<string | null> {
  if (!WRAPPED_PREVIEW) return Promise.resolve(null);
  const names = ["Afterglow", "Night Drive", "Silver Lines", "Orbit", "Blue Hour"];
  const artists = ["Nova", "Echo", "Lumen", "Sol", "Mira"];
  const summary: WrappedSummary = {
    year: YEAR, start: "2026-01-01", endExclusive: "2026-12-11",
    totalPlayedMs: 12548 * 60000, qualifiedPlays: 3021, uniqueTracks: 741,
    uniqueArtists: 186, artistIdentityVersion: 2, uniqueAlbums: 0, skips: 0, loops: 0, listeningSessions: 0,
    activeDays: 0, longestDay: null, byMonth: [], byHour: [], byContext: [], topAlbums: [],
    topTracks: names.map((title, i) => ({
      track_id: "demo:" + i, track: { title }, plays: 90 - i * 8, ms: 0,
    })),
    topArtists: artists.map((name, i) => ({ artist_key: "name:" + name, name, plays: 125 - i * 13, ms: 0 })),
  };
  return renderWrapped(summary, "DEMO — NOT YOUR LISTENING DATA", locale, true).catch(() => null);
}

/** Prepare an account-scoped final JPEG before the card is opened. No image
 * request, rendering or API call is performed by the click handler. */
export function prepareWrapped(owner = wrappedOwner(), locale: Locale = getStoredLocale()): Promise<string | null> {
  if (!owner || wrappedOwner() !== owner) return Promise.resolve(null);
  const key = cacheKey(owner, locale);
  const stored = readWrapped(owner, locale);
  if (stored) return Promise.resolve(stored);
  const active = pending.get(key);
  if (active) return active;
  if (Date.now() < (retryAfter.get(key) ?? 0)) return Promise.resolve(null);
  const request = (async () => {
    try {
      const user = getAuthSession()?.user;
      const summary = await api.getWrappedSummary(YEAR);
      if (summary.year !== YEAR || !Array.isArray(summary.topTracks) || !Array.isArray(summary.topArtists) ||
          wrappedOwner() !== owner) return null;
      const image = await renderWrapped(summary, user?.displayName || user?.username || "Oryva", locale);
      if (wrappedOwner() !== owner || !image.startsWith(JPEG_PREFIX)) return null;
      writeWrapped(owner, locale, image);
      return image;
    } catch { retryAfter.set(key, Date.now() + RETRY_MS); return null; }
    finally { pending.delete(key); }
  })();
  pending.set(key, request);
  return request;
}
