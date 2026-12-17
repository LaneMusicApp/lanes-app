import { SITE_HEAD, SITE_BRAND, SITE_CSS, SITE_DOWNLOAD } from "./website-brand.mjs";
import { splitProfileBio } from "./profile-links.mjs";
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Account avatars may be uploaded raster images, not just remote HTTPS URLs.
// Do not permit SVG/HTML data URLs or arbitrary data payloads.
export function profileImage(value, accountOrigin) {
  if (typeof value !== "string" || !value) return "";
  if (value.startsWith("data:")) {
    if (value.length > 8 * 1024 * 1024) return "";
    return /^data:image\/(?:jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo|gif;base64,R0lGOD[dl]h|webp;base64,UklGR)[A-Za-z0-9+/=]+$/.test(value) ? value : "";
  }
  if (value.length > 4096) return "";
  try {
    const url = value.startsWith("/") && !value.startsWith("//") ? new URL(value, accountOrigin) : new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

export function renderUnavailableProfilePage() {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Профиль приватный — Oryva</title><meta name="robots" content="noindex">${SITE_HEAD}
<style>${SITE_CSS}body{display:grid;place-items:center;text-align:center}main{width:min(100%,480px)}.card{padding:32px 24px}.lock{font-size:32px;margin-bottom:16px}h1{font-size:clamp(24px,5vw,30px);line-height:1.15;letter-spacing:-.045em;margin:0 0 14px}p{font-size:14px;line-height:1.65;color:var(--muted);margin:0}.card .button{margin-top:24px;width:100%}</style></head><body><main>${SITE_BRAND}<section class="card"><div class="lock" aria-hidden="true">🔒</div><h1>Профиль приватный или недоступен</h1><p>Владелец мог закрыть свой профиль. Чтобы он был виден по ссылке, нужно включить «Публичный профиль» в настройках Oryva.</p><a class="button" href="https://lane-app.site/">На главную Oryva</a></section></main></body></html>`;
}

export function renderProfilePage(share, origin, previews = new Map()) {
  const profile = share.profile;
  const name = profile.displayName?.trim() || profile.username?.trim() || "Oryva";
  const description = [profile.username && `@${profile.username} в Oryva`, profile.bio].filter(Boolean).join(" · ") || "Музыкальный профиль в Oryva";
  const open = `lane://share?id=${encodeURIComponent(share.id)}`;
  const intent = `intent://share?id=${encodeURIComponent(share.id)}#Intent;scheme=lane;package=com.therikky.lane;S.browser_fallback_url=${encodeURIComponent(`${origin}/s/${share.id}`)};end`;
  const artwork = (url, initial, className) => url
    ? `<img class="${className}" src="${escape(url)}" alt="" referrerpolicy="no-referrer">`
    : `<span class="${className} placeholder" aria-hidden="true">${escape(initial)}</span>`;
  const musicLink = (type, id) => `lane://${type}?id=${encodeURIComponent(id)}`;
  const artist = profile.artist ? `<a class="music-row artist" href="${escape(musicLink("artist", profile.artist.id))}">${artwork(profile.artist.coverUrl, profile.artist.name.slice(0, 1), "artwork")}<span class="music-title"><strong>${escape(profile.artist.name)}</strong></span><span class="play" aria-hidden="true">↗</span></a>` : "";
  const tracks = (profile.tracks || []).map(track => `<a class="music-row" href="${escape(musicLink("track", track.id))}" aria-label="${escape(`Слушать ${track.title} в Oryva`)}">${artwork(track.coverUrl, "♪", "artwork")}<span class="music-title"><strong>${escape(track.title)}</strong><small>${escape(track.artists)}</small></span><span class="play" aria-hidden="true">▶</span></a>`).join("");
  const thumbnail = `${origin}/thumb/${encodeURIComponent(share.id)}.jpg`;
  const imageType = profile.avatarUrl.startsWith("data:") ? profile.avatarUrl.slice(5, profile.avatarUrl.indexOf(";")) : "";
  const bio = splitProfileBio(profile.bio).map(part => {
    if (part.type === "text") return escape(part.text);
    const linked = previews.get(part.id);
    const href = `${origin}/s/${encodeURIComponent(part.id)}`;
    if (!linked) return `<a class="bio-link" href="${escape(href)}">${escape(part.url)}</a>`;
    const linkedName = linked.displayName?.trim() || linked.username?.trim() || "Oryva";
    const avatarClass = linked.type === "profile" ? "bio-avatar" : "bio-avatar bio-track-art";
    const image = linked.avatarUrl ? `${origin}/thumb/${encodeURIComponent(part.id)}.jpg` : linked.coverUrl;
    const avatar = image
      ? `<img class="${avatarClass}" src="${escape(image)}" alt="" referrerpolicy="no-referrer">`
      : `<span class="${avatarClass} placeholder" aria-hidden="true">${escape(linkedName.slice(0, 1).toUpperCase())}</span>`;
    return `<a class="bio-account" href="${escape(href)}" title="${escape(linked.username ? `@${linked.username}` : linkedName)}">${avatar}<span class="bio-account-name">${escape(linkedName)}</span></a>`;
  }).join("");
  const count = value => Number.isFinite(value) ? escape(new Intl.NumberFormat("ru").format(Math.max(0, value))) : "—";
  const minutes = Number.isFinite(profile.listenedDurationMs) ? Math.floor(Math.max(0, profile.listenedDurationMs) / 60000) : null;
  const listening = minutes == null ? "—" : minutes >= 60 ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин` : `${minutes} мин`;
  const stats = `<dl class="stats"><div><dt>Время прослушивания</dt><dd>${listening}</dd></div><div><dt>В избранном</dt><dd>${count(profile.likedTracksCount)}</dd></div><div><dt>Подписчики</dt><dd>${count(profile.followersCount)}</dd></div></dl>`;
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${SITE_HEAD}
<title>${escape(name)} — Oryva</title><meta name="description" content="${escape(description)}">
<meta property="og:type" content="profile"><meta property="og:site_name" content="Oryva"><meta property="og:title" content="${escape(name)} — Oryva"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${escape(origin)}/s/${share.id}">
${profile.username ? `<meta property="profile:username" content="${escape(profile.username)}">` : ""}
${profile.avatarUrl ? `<meta property="og:image" content="${escape(thumbnail)}"><meta property="og:image:secure_url" content="${escape(thumbnail)}">${imageType ? `<meta property="og:image:type" content="${escape(imageType)}">` : ""}<meta property="og:image:alt" content="Аватар ${escape(name)}"><meta name="twitter:image" content="${escape(thumbnail)}"><meta name="twitter:image:alt" content="Аватар ${escape(name)}">` : ""}
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${escape(name)} — Oryva"><meta name="twitter:description" content="${escape(description)}">
<style>${SITE_CSS}
main{width:min(100%,720px);margin:0 auto}.banner{display:block;width:100%;aspect-ratio:3/1;object-fit:cover;background:radial-gradient(ellipse at 10% 0%,#535358,transparent 65%),#151517;border-bottom:1px solid #ffffff15}.body{padding:0 26px 26px}.identity{position:relative;display:flex;flex-direction:column;align-items:center;gap:12px;margin-top:-48px;text-align:center}.avatar{height:112px;width:112px;flex-shrink:0;border:5px solid #101011;border-radius:50%;object-fit:cover;background:var(--control);box-shadow:0 6px 25px #0008}.avatar.placeholder{font-size:40px}.name{min-width:0;width:100%}h1{margin:0;font-size:clamp(28px,5vw,36px);line-height:1.15;overflow-wrap:anywhere;letter-spacing:-.045em;font-weight:620}.username{color:var(--muted);margin:7px 0 0;font-size:14px}.bio{font-size:14px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;margin:22px 0 0;text-align:center}.android-open{display:none}.music{margin:26px 0 0}.music h2{font-size:21px;font-weight:600;letter-spacing:-.035em;margin:0 0 14px}.music-list{padding:8px 16px;border-radius:var(--radius)}.music-row{display:flex;align-items:center;gap:13px;padding:12px 0;color:var(--text)}.music-row+.music-row{border-top:1px solid var(--border)}.artwork{height:52px;width:52px;flex-shrink:0;object-fit:cover;border-radius:12px;font-size:22px;background:var(--control)}.artist .artwork{border-radius:50%}.music-title{display:flex;flex-direction:column;gap:5px;min-width:0;flex:1}.music-title strong,.music-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.music-title strong{font-size:14px;font-weight:650}.music-title small,.hint{font-size:12px;color:var(--muted)}.play{display:grid;place-items:center;width:34px;height:34px;border-radius:50%;border:1px solid var(--border);background:var(--control);font-size:13px;flex-shrink:0}.hint{margin:12px 0;text-align:center;line-height:1.6}.music-row:hover .play{border-color:#888}
.stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:24px 0 0;padding-top:18px;border-top:1px solid var(--border);text-align:center}.stats>div{display:flex;flex-direction:column;gap:7px;min-width:0}.stats dt{order:2;font-size:11px;line-height:1.4;color:var(--muted);overflow-wrap:anywhere}.stats dd{order:1;margin:0;font-size:16px;font-weight:650;line-height:1.4;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.empty-music{margin:0;padding:16px;font-size:13px;line-height:1.6;color:var(--muted)}.bio-account{display:inline-flex;vertical-align:middle;align-items:center;gap:6px;padding:2px 8px 2px 2px;margin:2px 1px;border-radius:999px;background:var(--control);color:var(--text);font-size:13px;font-weight:650;max-width:100%;line-height:1.35}.bio-avatar{display:grid;place-items:center;width:22px;height:22px;object-fit:cover;border-radius:50%;font-size:12px;flex-shrink:0;background:var(--surface)}.bio-track-art{border-radius:4px}.bio-account-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px}.bio-link{color:inherit;text-decoration:underline}
@media(max-width:480px){.body{padding:0 18px 20px}.identity{margin-top:-36px}.avatar{width:90px;height:90px}.stats{gap:8px}.stats dd{font-size:14px}}</style></head><body><main>${SITE_BRAND}<section class="card">
${profile.banner ? `<img class="banner" src="${escape(profile.banner)}" alt="" referrerpolicy="no-referrer">` : '<div class="banner"></div>'}
<div class="body"><div class="identity">${artwork(profile.avatarUrl, name.slice(0, 1).toUpperCase(), "avatar")}<div class="name"><h1>${escape(name)}</h1>${profile.username ? `<p class="username">@${escape(profile.username)}</p>` : ""}</div></div>
${profile.bio ? `<p class="bio">${bio}</p>` : ""}${stats}<div class="actions"><a class="button" href="${escape(open)}">Открыть в Oryva</a><a class="button secondary" href="${SITE_DOWNLOAD}" target="_blank" rel="noopener noreferrer">Скачать Oryva</a></div>
<a class="android-open" href="${escape(intent)}">Открыть на Android</a></div></section>
${artist || tracks ? `<section class="music"><h2>${artist ? "Любимый исполнитель" : "Любимый трек"}</h2><div class="music-list">${artist}${tracks}</div><p class="hint">${artist ? "Нажмите на исполнителя, чтобы открыть его музыку в Oryva." : "Нажмите на трек, чтобы послушать его в Oryva."}</p></section>` : '<section class="music"><h2>Любимая музыка</h2><div class="music-list"><p class="empty-music">Любимый трек или исполнитель пока не выбран.</p></div></section>'}
</main></body></html>`;
}
