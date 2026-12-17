import { SITE_HEAD, SITE_BRAND, SITE_CSS, SITE_DOWNLOAD } from "./website-brand.mjs";
const TYPES = new Set(["track", "album", "artist", "playlist", "profile"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUserPlaylist = id => UUID.test(id) || id.startsWith("pl-");
export function validEntity(type, id) {
  if (typeof id !== "string" || !TYPES.has(type) || /^(?:local:|daily-mix|mix-|yt-account:)/.test(id) || id === "likes") return false;
  if (type === "profile") return /^(liner|hyprr):[A-Za-z0-9_-]{1,200}$/.test(id);
  if (type === "track" && /^(?:sc:\d{1,20}|au:[A-Za-z0-9_-]{1,64})$/.test(id)) return true;
  if (type === "artist" && /^sc_user_\d{1,20}$/.test(id)) return true;
  if (["album", "playlist"].includes(type) && /^sc_playlist_\d{1,20}$/.test(id)) return true;
  return ({ track: /^[A-Za-z0-9_-]{11}$/, album: /^MPRE[A-Za-z0-9_-]{4,64}$/, artist: /^UC[A-Za-z0-9_-]{22}$/, playlist: /^(?:PL|VLPL|OLAK5uy_)[A-Za-z0-9_-]{4,180}$/ })[type].test(id) || (type === "playlist" && isUserPlaylist(id) && id.length <= 100);
}
export function safeImage(value) {
  if (typeof value !== "string" || value.length > 4096) return "";
  try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password ? u.href : ""; } catch { return ""; }
}
export function snapshotOf(value) {
  return { title: typeof value?.title === "string" ? value.title.trim().slice(0, 300) : "", subtitle: typeof value?.subtitle === "string" ? value.subtitle.slice(0, 500) : "", coverUrl: safeImage(value?.coverUrl), artistAvatarUrl: safeImage(value?.artistAvatarUrl) || undefined };
}
export function publicPlaylistSnapshot(row) {
  const description = row.description || "";
  const coverUrl = description.match(/⁣lane-cover:([^\s⁣]+)/)?.[1];
  return snapshotOf({ title: row.title, subtitle: description.replace(/\s*⁣lane-(cover|local|source):([^\s⁣]+)/g, "").trim(), coverUrl });
}
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export function renderSharePage(share, origin) {
  const { title, subtitle, coverUrl } = share.snapshot;
  const artistAvatarUrl = safeImage(share.snapshot.artistAvatarUrl);
  const labels = { track: "Трек", album: "Альбом", artist: "Исполнитель", playlist: "Плейлист", profile: "Профиль" };
  const sender = share.sender.username ? `@${share.sender.username}` : share.sender.displayName;
  const description = [subtitle, `Поделился ${sender}`].filter(Boolean).join(" · ");
  const author = share.type === "track" && subtitle
    ? `<div class="author">${artistAvatarUrl ? `<img src="${escape(artistAvatarUrl)}" alt="" referrerpolicy="no-referrer">` : `<span class="author-mark" aria-hidden="true">${escape(subtitle.slice(0, 1).toUpperCase())}</span>`}<span>${escape(subtitle)}</span></div>`
    : subtitle ? `<p class="subtitle">${escape(subtitle)}</p>` : "";
  const senderMarkup = `<div class="sender${share.type === "track" ? " sender-inline" : ""}">Поделился <b>${escape(sender)}</b></div>`;
  const href = `lane://share?id=${encodeURIComponent(share.id)}`;
  const appLink = `${origin}/s/${encodeURIComponent(share.id)}`;
  const androidIntent = `intent://share?id=${encodeURIComponent(share.id)}#Intent;scheme=lane;package=com.therikky.lane;S.browser_fallback_url=${encodeURIComponent(appLink)};end`;
  const thumbnail = `${origin}/thumb/${encodeURIComponent(share.id)}.jpg`;
  const download = SITE_DOWNLOAD;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${SITE_HEAD}<title>${escape(title)} — Oryva</title><meta name="description" content="${escape(description)}"><meta property="og:type" content="website"><meta property="og:site_name" content="Oryva"><meta property="og:title" content="${escape(title)} — Oryva"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${escape(origin)}/s/${share.id}">${coverUrl ? `<meta property="og:image" content="${escape(thumbnail)}"><meta property="og:image:secure_url" content="${escape(thumbnail)}"><meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="480"><meta property="og:image:height" content="480"><meta property="og:image:alt" content="Обложка: ${escape(title)}"><meta name="twitter:image" content="${escape(thumbnail)}">` : ""}<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${escape(title)} — Oryva"><meta name="twitter:description" content="${escape(description)}"><style>${SITE_CSS}
body{display:grid;place-items:center}.share-shell{width:min(100%,560px)}.card{padding:26px}.item{display:flex;align-items:center;gap:22px;text-align:left}.info{min-width:0}.cover{display:block;width:clamp(112px,30vw,166px);aspect-ratio:1;flex:0 0 auto;object-fit:cover;border-radius:17px;box-shadow:0 8px 26px #0008;border:1px solid #ffffff16}.cover.placeholder{display:grid;font-size:42px}.artist-avatar,.artist-placeholder{border-radius:50%}.artist-placeholder{font-size:48px}.kind{color:var(--muted);text-transform:uppercase;letter-spacing:.13em;font-size:11px;font-weight:650;margin:0 0 8px}h1{font-size:clamp(24px,5vw,32px);line-height:1.12;letter-spacing:-.045em;margin:0;overflow-wrap:anywhere;font-weight:620}.subtitle,.author{color:var(--muted);line-height:1.45;overflow-wrap:anywhere;margin:9px 0 0;font-size:14px}.author{display:flex;align-items:center;gap:8px;min-width:0}.author img,.author-mark{width:26px;height:26px;flex-shrink:0;border-radius:50%;object-fit:cover}.author-mark{display:grid;place-items:center;background:var(--control);color:var(--muted);font-size:12px;font-weight:650}.sender{display:flex;align-items:center;gap:7px;border-top:1px solid var(--border);margin:22px 0 0;padding-top:16px;color:var(--muted);font-size:13px;overflow-wrap:anywhere}.sender b{color:var(--text);font-weight:600}.sender-inline{display:block;border:0;margin:9px 0 0;padding:0}.actions{margin-top:24px}
@media(max-width:600px){.item{flex-direction:column;text-align:center;gap:18px}.cover{width:min(60vw,238px)}.info{width:100%;text-align:center}.author{justify-content:center}.sender-inline{text-align:center}}@media(max-width:480px){.card{padding:20px}.actions{margin-top:20px}}</style></head><body><main class="share-shell">${SITE_BRAND}<section class="card" aria-label="Общая музыка"><div class="item">${coverUrl ? `<img class="cover${share.type === "artist" ? " artist-avatar" : ""}" src="${escape(coverUrl)}" alt="${share.type === "artist" ? "Аватар исполнителя" : "Обложка"}: ${escape(title)}" referrerpolicy="no-referrer">` : `<div class="cover placeholder${share.type === "artist" ? " artist-placeholder" : ""}" aria-hidden="true">${share.type === "artist" ? escape(title.slice(0, 1).toUpperCase()) : "♫"}</div>`}<div class="info">${share.type === "track" ? "" : `<p class="kind">${labels[share.type]}</p>`}<h1>${escape(title)}</h1>${author}${share.type === "track" ? senderMarkup : ""}</div></div>${share.type === "track" ? "" : senderMarkup}<div class="actions"><a class="button open" href="${escape(href)}" data-android-intent="${escape(androidIntent)}">Открыть в Oryva</a><a class="button secondary download" href="${download}">Скачать Oryva</a></div></section></main><script>document.querySelector(".open")?.addEventListener("click",event=>{if(/Android/i.test(navigator.userAgent)){event.preventDefault();location.href=event.currentTarget.dataset.androidIntent}})</script></body></html>`;
}
