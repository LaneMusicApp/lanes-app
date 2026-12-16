import { searchSoundCloud, soundCloudArtist } from "./soundcloud-search.mjs";
import { followerCount } from "./profile-followers.mjs";
import { profileLinkIds, splitProfileBio } from "./profile-links.mjs";
import { profileCustomization, normalizeProfile } from "./profile-customization.mjs";
import { clientPolicy } from "./client-policy.mjs";
import { integrationSession } from "./integration-sessions.mjs";
import { schemaStatements } from "./schema.mjs";
import { trackComments } from "./track-comments.mjs";
import { sidebarPins } from "./sidebar-pins.mjs";
import { isUserPlaylist, publicPlaylistSnapshot, renderSharePage, snapshotOf, validEntity, safeImage } from "./presentation.mjs";
import identity from "./app-identity.json" with { type: "json" };
import { profileImage, renderProfilePage, renderUnavailableProfilePage } from "./profile-presentation.mjs";

const PUBLIC_ORIGIN = "https://lane-app.site";
const NEW_ACCOUNT_ORIGIN = "https://lane-account-api.nidenseekn.workers.dev";
const ACCOUNT_ORIGIN = "https://api.tryliner.fun";
const initializedDatabases = new WeakMap();
async function initializeDatabase(env) {
  const db = requireDatabase(env);
  let ready = initializedDatabases.get(db);
  if (!ready) {
    ready = (async () => {
      await db.batch(schemaStatements.map(sql => db.prepare(sql)));
      const table = await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='shared_links'").first();
      if (table && !table.sql.includes("'profile'")) {
        // D1 batches are transactional: retain all existing links while widening the CHECK constraint.
        await db.batch([
          db.prepare(schemaStatements.find(sql => sql.startsWith("CREATE TABLE IF NOT EXISTS shared_links ")).replace("IF NOT EXISTS shared_links", "shared_links_profile_migration")),
          db.prepare("INSERT INTO shared_links_profile_migration SELECT * FROM shared_links"),
          db.prepare("DROP TABLE shared_links"),
          db.prepare("ALTER TABLE shared_links_profile_migration RENAME TO shared_links"),
          db.prepare(schemaStatements.find(sql => sql.startsWith("CREATE INDEX IF NOT EXISTS shared_links_sender_created"))),
        ]);
      }
    })();
    initializedDatabases.set(db, ready);
    ready.catch(() => initializedDatabases.delete(db));
  }
  await ready;
}
const MAX_BODY = 32 * 1024;
class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const error = (status, code, message) => { throw new HttpError(status, code, message); };
const json = (value, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
function accountOrigin(env) {
  const origin = new URL(env.ACCOUNT_API_ORIGIN || ACCOUNT_ORIGIN);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.hostname === "lane-app.site") error(503, "CONFIGURATION_ERROR", "Invalid account service configuration.");
  return origin;
}
async function accountRequest(env, path, authorization, origin = accountOrigin(env)) {
  const headers = new Headers({ accept: "application/json", "user-agent": identity.userAgent });
  if (authorization) headers.set("authorization", authorization);
  if (!env.signRequest) error(503, "CONFIGURATION_ERROR", "Account signer is unavailable.");
  for (const [key, value] of Object.entries(env.signRequest("GET", path, ""))) headers.set(key, value);
  const response = await fetch(new URL(path, origin), { headers, redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status)) error(response.status, "ACCOUNT_ACCESS_DENIED", "Account or playlist is unavailable.");
    error(502, "ACCOUNT_SERVICE_UNAVAILABLE", "Account service is temporarily unavailable.");
  }
  return response.json();
}
async function authenticatedUser(request, env, backend = "liner") {
  const authorization = request.headers.get("authorization");
  if (!authorization?.match(/^Bearer\s+\S+$/i)) error(401, "UNAUTHORIZED", "Sign in to share.");
  const user = await accountRequest(env, "/v1/me", authorization, backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env));
  if (!user || typeof user.id !== "string" || !user.id || user.id.length > 200) error(502, "ACCOUNT_SERVICE_UNAVAILABLE", "Invalid account response.");
  return { user, authorization };
}
async function youtubeAuthState(request, env, signOut = false) {
  const { user } = await authenticatedUser(request, env);
  const db = requireDatabase(env);
  if (signOut) {
    const [legacy] = await db.batch([
      db.prepare("INSERT INTO youtube_auth_state(user_id,revision) VALUES(?,1) ON CONFLICT(user_id) DO UPDATE SET revision=youtube_auth_state.revision+1 RETURNING revision").bind(user.id),
      db.prepare("INSERT INTO integration_sessions(owner,provider,revision,payload) VALUES(?,'youtube',1,NULL) ON CONFLICT(owner,provider) DO UPDATE SET revision=integration_sessions.revision+1,payload=NULL").bind(JSON.stringify(["liner", user.id])),
    ]);
    return json({ revision: Number(legacy.results?.[0]?.revision) || 0 });
  }
  const row = await db.prepare("SELECT revision FROM youtube_auth_state WHERE user_id=?").bind(user.id).first();
  return json({ revision: Number(row?.revision) || 0 });
}
function requireDatabase(env) {
  if (!env.DB) error(503, "DATABASE_NOT_CONFIGURED", "Bind the Lane D1 database first.");
  return env.DB;
}
async function readBody(request, maxBody = MAX_BODY) {
  if (Number(request.headers.get("content-length")) > maxBody) error(413, "BODY_TOO_LARGE", "Request is too large.");
  const reader = request.body?.getReader();
  if (!reader) error(400, "INVALID_INPUT", "Expected JSON.");
  let text = "", size = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBody) { await reader.cancel(); error(413, "BODY_TOO_LARGE", "Request is too large."); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const result = JSON.parse(text);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error();
    return result;
  } catch (cause) {
    if (cause instanceof HttpError) throw cause;
    error(400, "INVALID_INPUT", "Expected a JSON object.");
  } finally { reader.releaseLock(); }
}
async function publicPlaylist(env, id) {
  const row = await requireDatabase(env).prepare("SELECT * FROM public_playlists WHERE id=?").bind(id).first();
  if (!row) error(404, "NOT_FOUND", "Playlist is unavailable.");
  // Check the live public list on every read. No account tokens are saved in D1.
  const backendRow = await requireDatabase(env).prepare("SELECT backend FROM public_playlist_backends WHERE id=?").bind(id).first();
  const origin = backendRow?.backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env);
  const list = await accountRequest(env, `/v1/users/${encodeURIComponent(row.owner_id)}/playlists`, undefined, origin);
  if (!Array.isArray(list.items) || !list.items.some(item => item.id === id && item.isPublic === true)) error(404, "NOT_FOUND", "Playlist is no longer public.");
  return JSON.parse(row.document_json);
}
async function publicProfile(env, entityId, byUsername = false, includeFollowers = true) {
  const [backend, identifier] = entityId.split(":");
  let user;
  try {
    user = await accountRequest(env, `/v1/users/${encodeURIComponent(identifier)}`, undefined, backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env));
  } catch (cause) {
    if (cause instanceof HttpError && [401, 403, 404].includes(cause.status)) error(404, "PROFILE_UNAVAILABLE", "Этот профиль приватный или недоступен.");
    throw cause;
  }
  const id = user?.id;
  const matches = byUsername ? user?.username?.toLowerCase() === identifier.toLowerCase() : id === identifier;
  if (typeof id !== "string" || !matches || (user.isPublic ?? user.privacy?.isPublic) !== true) error(404, "PROFILE_UNAVAILABLE", "Этот профиль приватный или недоступен.");
  const [row, followers] = await Promise.all([
    requireDatabase(env).prepare("SELECT document_json FROM profile_customization WHERE owner=?").bind(JSON.stringify([backend, id])).first(),
    includeFollowers ? accountRequest(env, `/v1/users/${encodeURIComponent(id)}/followers`, undefined, backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env)).catch(() => null) : null,
  ]);
  const customization = normalizeProfile(row ? JSON.parse(row.document_json) : {});
  const count = value => {
    if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
  };
  // Explicit allowlist: never expose email, privacy settings or account credentials.
  return {
    id, authBackend: backend, username: typeof user.username === "string" ? user.username.slice(0, 200) : "",
    displayName: typeof user.displayName === "string" ? user.displayName.slice(0, 300) : "",
    bio: typeof user.bio === "string" ? user.bio : "",
    avatarUrl: profileImage(user.avatarUrl, backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env)), banner: customization.banner || null,
    artist: customization.artist || null,
    tracks: customization.tracks || [],
    followersCount: followerCount(followers, count(user.followersCount)),
    followingCount: count(user.followingCount),
    listenedDurationMs: count(user.listenedDurationMs),
    likedTracksCount: count(user.likedTracksCount),
  };
}
async function findPublicProfile(env, backend, query, exact) {
  const unavailable = cause => cause instanceof HttpError && cause.code === "PROFILE_UNAVAILABLE";
  if (/^[\p{L}\p{N}_.-]{1,64}$/u.test(query)) {
    try { return await publicProfile(env, `${backend}:${query}`, true); }
    catch (cause) { if (!unavailable(cause)) throw cause; }
  }
  if (!exact && query.length >= 2) {
    const params = new URLSearchParams({ q: query });
    const origin = backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env);
    try {
      const users = await accountRequest(env, `/v1/users/search?${params}`, undefined, origin);
      const normalized = value => typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";
      const term = normalized(query);
      const ranked = (Array.isArray(users) ? users : []).filter(user =>
        typeof user?.id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(user.id)
        && (user.isPublic ?? user.privacy?.isPublic) === true)
        .map(user => {
          const names = [normalized(user.username), normalized(user.displayName)];
          return { id: user.id, rank: names.includes(term) ? 2 : names.some(name => name.startsWith(term)) ? 1 : 0 };
        }).filter(user => user.rank > 0).sort((a, b) => b.rank - a.rank);
      if (ranked[0] && ranked[0].rank !== ranked[1]?.rank) {
        return await publicProfile(env, `${backend}:${ranked[0].id}`);
      }
    } catch (cause) {
      if (!unavailable(cause) && !(cause instanceof HttpError && [401, 403, 404].includes(cause.status))) throw cause;
    }
  }
  error(404, "PROFILE_UNAVAILABLE", "Этот профиль приватный или недоступен.");
}
function profileSnapshot(profile) {
  return snapshotOf({ title: profile.displayName || profile.username || "Lane", subtitle: [profile.username && `@${profile.username}`, profile.bio].filter(Boolean).join(" · "), coverUrl: profile.avatarUrl });
}
function sanitizedPlaylist(detail, ownerId) {
  const playlist = detail?.playlist;
  if (!playlist || playlist.isPublic !== true || (playlist.ownerId && playlist.ownerId !== ownerId)) error(404, "NOT_FOUND", "Only public playlists can be shared.");
  if (!Array.isArray(detail.items)) error(502, "INVALID_PLAYLIST", "Invalid playlist response.");
  const snapshot = publicPlaylistSnapshot({ title: playlist.title, description: playlist.description });
  const safePlaylist = { id: playlist.id, title: snapshot.title, description: snapshot.subtitle + (snapshot.coverUrl ? `\n⁣lane-cover:${snapshot.coverUrl}` : ""), isPublic: true, ownerId,
    revision: playlist.revision, createdAt: playlist.createdAt, updatedAt: playlist.updatedAt };
  const items = detail.items.filter(item => item?.track?.id && !item.track.id.startsWith("local:")).map(item => {
    const track = item.track;
    return { id: item.id, position: item.position, addedAt: item.addedAt, track: {
      id: track.id, title: String(track.title || "").slice(0, 300), durationMs: Number(track.durationMs) || 0,
      artists: Array.isArray(track.artists) ? track.artists.slice(0, 30).map(artist => ({ id: artist.id, name: String(artist.name || "").slice(0, 300) })) : [],
      ...(track.cover?.url && safeImage(track.cover.url) ? { cover: { url: safeImage(track.cover.url) } } : {}),
      ...(track.album ? { album: { id: track.album.id, title: String(track.album.title || "").slice(0, 300) } } : {}),
    } };
  });
  const result = { playlist: safePlaylist, items };
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 900_000) error(413, "PLAYLIST_TOO_LARGE", "Playlist is too large to share.");
  return result;
}
async function createShare(request, env) {
  const body = await readBody(request);
  if (!validEntity(body.type, body.entityId)) error(400, "INVALID_INPUT", "This item cannot be shared.");
  const db = requireDatabase(env);
  const backend = body.authBackend ?? "liner";
  if (!["liner", "hyprr"].includes(backend)) error(400, "INVALID_INPUT", "Invalid account backend.");
  const { user, authorization } = await authenticatedUser(request, env, backend);
  const origin = backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env);
  const senderId = backend === "liner" ? user.id : JSON.stringify([backend, user.id]);
  let snapshot = snapshotOf(body.snapshot);
  if (body.type === "profile") {
    snapshot = profileSnapshot(await publicProfile(env, body.entityId));
  }
  let playlistDocument;
  if (body.type === "playlist" && isUserPlaylist(body.entityId)) {
    const existing = await db.prepare("SELECT * FROM public_playlists WHERE id=?").bind(body.entityId).first();
    const existingBackend = existing ? await db.prepare("SELECT backend FROM public_playlist_backends WHERE id=?").bind(body.entityId).first() : null;
    if (existing && (existing.owner_id !== user.id || (existingBackend?.backend ?? "liner") !== backend)) {
      const document = await publicPlaylist(env, body.entityId);
      snapshot = publicPlaylistSnapshot({ title: document.playlist.title, description: document.playlist.description });
    } else {
      const detail = await accountRequest(env, `/v1/me/playlists/${encodeURIComponent(body.entityId)}`, authorization, origin);
      if (detail?.playlist?.id !== body.entityId) error(502, "INVALID_PLAYLIST", "Playlist ID mismatch.");
      playlistDocument = sanitizedPlaylist(detail, user.id);
      snapshot = publicPlaylistSnapshot({ title: detail.playlist.title, description: detail.playlist.description });
    }
  }
  if (!snapshot.title) error(400, "INVALID_INPUT", "A title is required.");
  const id = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const sender = { username: typeof user.username === "string" ? user.username.slice(0, 200) : "", displayName: typeof user.displayName === "string" ? user.displayName.slice(0, 300) : "" };
  const now = Math.floor(Date.now() / 1000);
  const commands = [];
  if (playlistDocument) commands.push(db.prepare("INSERT INTO public_playlist_backends(id,backend) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET backend=excluded.backend").bind(body.entityId, backend));
  if (playlistDocument) commands.push(db.prepare("INSERT INTO public_playlists(id,owner_id,document_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET document_json=excluded.document_json").bind(body.entityId, user.id, JSON.stringify(playlistDocument)));
  // Conditional insertion keeps the hourly limit atomic even for concurrent requests.
  const insert = db.prepare("INSERT INTO shared_links(id,sender_id,sender_json,entity_type,entity_id,snapshot_json,created_at) SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM shared_links WHERE sender_id=? AND created_at>?)<100").bind(id, senderId, JSON.stringify(sender), body.type, body.entityId, JSON.stringify(snapshot), now, senderId, now - 3600);
  commands.push(insert);
  const results = await db.batch(commands);
  if (!results.at(-1)?.meta?.changes) error(429, "RATE_LIMITED", "Too many links. Try again later.");
  return json({ id, url: `${PUBLIC_ORIGIN}/s/${id}` }, 201);
}

async function writePlaylistArtwork(request, env, backend, playlistId) {
  const { user, authorization } = await authenticatedUser(request, env, backend);
  const origin = backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env);
  const detail = await accountRequest(env, `/v1/me/playlists/${encodeURIComponent(playlistId)}`, authorization, origin);
  if (detail?.playlist?.id !== playlistId || (detail.playlist.ownerId && detail.playlist.ownerId !== user.id)) {
    error(404, "NOT_FOUND", "Playlist is unavailable.");
  }
  await initializeDatabase(env);
  const db = requireDatabase(env);
  const owner = JSON.stringify([backend, user.id]);
  if (request.method === "DELETE") {
    await db.prepare("DELETE FROM playlist_artwork WHERE owner=? AND playlist_id=?").bind(owner, playlistId).all();
    return new Response(null, { status: 204 });
  }
  const { image } = await readBody(request, 260_000);
  if (typeof image !== "string" || image.length > 250_000 ||
      !/^data:image\/(?:jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo|webp;base64,UklGR)[A-Za-z0-9+/]*={0,2}$/.test(image)) {
    error(400, "INVALID_INPUT", "Expected a JPEG, PNG or WebP cover.");
  }
  try { atob(image.slice(image.indexOf(",") + 1)); }
  catch { error(400, "INVALID_INPUT", "Invalid cover image."); }
  const row = await db.prepare(`INSERT INTO playlist_artwork(id,owner,playlist_id,image,version) VALUES(?,?,?,?,?)
    ON CONFLICT(owner,playlist_id) DO UPDATE SET image=excluded.image,version=excluded.version RETURNING id,version`)
    .bind(crypto.randomUUID(), owner, playlistId, image, crypto.randomUUID()).first();
  return json({ url: `${PUBLIC_ORIGIN}/v1/playlist-artwork/${row.id}?v=${row.version}` });
}

async function readPlaylistArtwork(request, env, id) {
  await initializeDatabase(env);
  const row = await requireDatabase(env).prepare("SELECT image FROM playlist_artwork WHERE id=?").bind(id).first();
  if (!row) error(404, "NOT_FOUND", "Cover is unavailable.");
  const [header, base64] = row.image.split(",");
  const bytes = request.method === "HEAD" ? null : Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  return new Response(bytes, { headers: {
    "content-type": header.slice(5, header.indexOf(";")),
    "cache-control": "public, max-age=60",
  } });
}
async function loadShare(env, id, includeFollowers = true) {
  const row = await requireDatabase(env).prepare("SELECT * FROM shared_links WHERE id=?").bind(id).first();
  if (!row) error(404, "NOT_FOUND", "Link is unavailable.");
  let snapshot = JSON.parse(row.snapshot_json);
  let profile;
  if (row.entity_type === "profile") {
    profile = await publicProfile(env, row.entity_id, false, includeFollowers);
    snapshot = profileSnapshot(profile);
  }
  if (row.entity_type === "playlist" && isUserPlaylist(row.entity_id)) {
    const document = await publicPlaylist(env, row.entity_id);
    snapshot = publicPlaylistSnapshot({ title: document.playlist.title, description: document.playlist.description });
  }
  return { id: row.id, type: row.entity_type, entityId: row.entity_id, snapshot, sender: JSON.parse(row.sender_json), ...(profile ? { profile } : {}) };
}
async function profileBioPreviews(env, share) {
  const ids = profileLinkIds(splitProfileBio(share.profile.bio));
  const previews = new Map();
  // Do not recursively render the linked profiles' bios or hold the main
  // profile hostage if an optional linked account is slow or unavailable.
  let timer;
  const pending = Promise.all(ids.map(async id => {
    try {
      const linked = id === share.id ? share : await loadShare(env, id, false);
      if (linked.type === "profile" && linked.profile) {
        const { displayName, username, avatarUrl } = linked.profile;
        previews.set(id, { type: "profile", entityId: linked.entityId, displayName, username, avatarUrl: Boolean(avatarUrl) });
      } else if (linked.type !== "profile" && linked.snapshot?.title) {
        previews.set(id, { type: linked.type, entityId: linked.entityId, displayName: linked.snapshot.title, subtitle: linked.snapshot.subtitle, coverUrl: safeImage(linked.snapshot.coverUrl || linked.snapshot.artistAvatarUrl) });
      }
    } catch { /* Leave unavailable links as ordinary URLs. */ }
  }));
  try { await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]); }
  finally { clearTimeout(timer); }
  return previews;
}
async function withBioPreviews(env, share) {
  const previews = await profileBioPreviews(env, share);
  return { ...share, bioPreviews: Array.from(previews, ([id, preview]) => ({
    id, type: preview.type, entityId: preview.entityId,
    snapshot: { title: preview.displayName || preview.username || "Lane", subtitle: preview.subtitle, coverUrl: preview.coverUrl },
    ...(preview.type === "profile" ? { profile: { displayName: preview.displayName, username: preview.username,
      avatarUrl: preview.avatarUrl ? `${PUBLIC_ORIGIN}/thumb/${encodeURIComponent(id)}.jpg` : "" } } : {}),
  })) };
}
async function readShare(request, env, id, html) {
  let share;
  try { share = await loadShare(env, id); }
  catch (cause) {
    if (!html || !(cause instanceof HttpError) || cause.code !== "PROFILE_UNAVAILABLE") throw cause;
    return new Response(request.method === "HEAD" ? null : renderUnavailableProfilePage(), { status: 404, headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    } });
  }
  if (!html) return request.method === "HEAD" ? new Response(null, { headers: { "cache-control": "no-store" } })
    : json(share.type === "profile" && new URL(request.url).searchParams.get("bioPreviews") === "1" ? await withBioPreviews(env, share) : share);
  const previews = request.method !== "HEAD" && share.type === "profile" ? await profileBioPreviews(env, share) : undefined;
  return new Response(request.method === "HEAD" ? null : (share.type === "profile" ? renderProfilePage(share, PUBLIC_ORIGIN, previews) : renderSharePage(share, PUBLIC_ORIGIN)), { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  } });
}
async function readThumbnail(request, env, id) {
  const share = await loadShare(env, id, false);
  if (share.type === "profile" && share.profile.avatarUrl.startsWith("data:")) {
    const [header, base64] = share.profile.avatarUrl.split(",");
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    return new Response(request.method === "HEAD" ? null : bytes, { headers: {
      "content-type": header.slice(5, header.indexOf(";")), "cache-control": "no-store", "x-content-type-options": "nosniff",
    } });
  }
  // Profile avatars must remain live and revocable. Redirect public HTTPS
  // images rather than relying on a paid image transformation or caching a
  // previous owner's avatar. The profile's public status is checked above.
  if (share.type === "profile") {
    const avatar = safeImage(share.profile.avatarUrl);
    if (!avatar) error(404, "NOT_FOUND", "Avatar is unavailable.");
    return new Response(null, { status: 302, headers: {
      "location": avatar, "cache-control": "no-store", "referrer-policy": "no-referrer",
    } });
  }
  const source = safeImage(share.snapshot.coverUrl);
  if (!source) error(404, "NOT_FOUND", "Cover is unavailable.");
  const cacheKey = new Request(`https://lane-app.site/__thumb-cache/${id}.jpg`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cached = cache ? await cache.match(cacheKey) : null;
  if (cached) return request.method === "HEAD" ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
  const transformed = await fetch(source, { cf: { image: { width: 480, height: 480, fit: "cover", format: "jpeg", quality: 78 } } });
  if (!transformed.ok || !transformed.headers.get("content-type")?.startsWith("image/")) error(502, "IMAGE_UNAVAILABLE", "Cover could not be prepared.");
  const response = new Response(request.method === "HEAD" ? null : transformed.body, { headers: {
    "content-type": "image/jpeg", "cache-control": "public, max-age=3600, s-maxage=86400", "x-content-type-options": "nosniff",
  } });
  if (cache) await cache.put(cacheKey, response.clone());
  return response;
}
async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  const soundCloudArtistMatch = url.pathname.match(/^\/v1\/public\/soundcloud\/artists\/(\d{1,20})$/);
  if (soundCloudArtistMatch) return request.method === "GET" ? soundCloudArtist(request, soundCloudArtistMatch[1]) : json({ code: "METHOD_NOT_ALLOWED" }, 405);
  if (url.pathname === "/v1/public/soundcloud/search/tracks") return request.method === "GET" ? searchSoundCloud(request) : json({ code: "METHOD_NOT_ALLOWED" }, 405);
  if (url.pathname === "/v1/public/profile-by-username" && request.method === "GET") {
    const backend = url.searchParams.get("backend") ?? "liner";
    const username = (url.searchParams.get("username") ?? "").trim();
    if (!["liner", "hyprr"].includes(backend) || !/^[\p{L}\p{N}_. -]{1,64}$/u.test(username)) error(404, "PROFILE_UNAVAILABLE", "Profile unavailable.");
    await initializeDatabase(env);
    const profile = await findPublicProfile(env, backend, username, url.searchParams.get("exact") === "1");
    const share = { id: profile.id, type: "profile", entityId: `${backend}:${profile.id}`, snapshot: profileSnapshot(profile), sender: { username: profile.username, displayName: profile.displayName }, profile };
    return json(url.searchParams.get("bioPreviews") === "1" ? await withBioPreviews(env, share) : share);
  }
  if (/^\/v1\/track-comments(?:\/|$)/.test(url.pathname)) {
    const match = url.pathname.match(/^\/v1\/track-comments\/([A-Za-z0-9_:-]{1,68})(?:\/(\d{1,16})(?:\/(photo|profile|avatar))?)?$/);
    if (!match || !validEntity("track", match[1])) return json({ code: "NOT_FOUND" }, 404);
    const backend = url.searchParams.get("backend") ?? "liner";
    if (!["liner", "hyprr"].includes(backend)) error(400, "INVALID_INPUT", "Invalid account backend.");
    const { user } = await authenticatedUser(request, env, backend);
    await initializeDatabase(env);
    return trackComments(request, requireDatabase(env), {
      trackId: match[1], commentId: match[2], resource: match[3], url, readBody, json, error,
      account: { user, owner: JSON.stringify([backend, user.id]) },
      authorAvatar: (author, maxLength = 2048) => {
        const avatar = profileImage(author.avatarUrl, backend === "hyprr" ? NEW_ACCOUNT_ORIGIN : accountOrigin(env));
        return avatar.length <= maxLength ? avatar : "";
      },
      authorProfile: async owner => {
        const entityId = JSON.parse(owner).join(":");
        if (!validEntity("profile", entityId)) error(404, "PROFILE_UNAVAILABLE", "Profile unavailable.");
        const profile = await publicProfile(env, entityId);
        return { id: match[2], type: "profile", entityId, snapshot: profileSnapshot(profile), sender: { username: profile.username, displayName: profile.displayName }, profile };
      },
    });
  }
  const profile = url.pathname.match(/^\/v1\/me\/profile-customization\/(liner|hyprr)$/);
  if (profile) {
    const backend = profile[1];
    const { user } = await authenticatedUser(request, env, backend);
    await initializeDatabase(env);
    return profileCustomization(request, env, { owner: JSON.stringify([backend, user.id]), readBody, json, error });
  }
  if (url.pathname.startsWith("/v1/me/profile-customization")) return json({ code: "NOT_FOUND" }, 404);
  const pins = url.pathname.match(/^\/v1\/me\/sidebar-pins\/(liner|hyprr)\/([^/]+)$/);
  if (pins) {
    const [, backend, encodedId] = pins;
    const { user } = await authenticatedUser(request, env, backend);
    if (encodeURIComponent(user.id) !== encodedId) return json({ code: "NOT_FOUND" }, 404);
    await initializeDatabase(env);
    return sidebarPins(request, requireDatabase(env), { owner: JSON.stringify([backend, user.id]), readBody, json, error });
  }
  if (url.pathname.startsWith("/v1/me/sidebar-pins")) return json({ code: "NOT_FOUND" }, 404);
  const integration = url.pathname.match(/^\/v1\/me\/integration-sessions\/(liner|hyprr)\/(youtube|yandex)$/);
  if (integration) {
    const [, backend, provider] = integration;
    const { user } = await authenticatedUser(request, env, backend);
    await initializeDatabase(env);
    return integrationSession(request, env, { owner: JSON.stringify([backend, user.id]), provider, readBody, json });
  }
  if (url.pathname.startsWith("/v1/me/integration-sessions")) return json({ code: "NOT_FOUND" }, 404);
  const artworkWrite = url.pathname.match(/^\/v1\/me\/playlist-artwork\/(liner|hyprr)\/([A-Za-z0-9_-]{1,100})$/);
  if (artworkWrite && ["PUT", "DELETE"].includes(request.method)) return writePlaylistArtwork(request, env, artworkWrite[1], artworkWrite[2]);
  const artworkRead = url.pathname.match(/^\/v1\/playlist-artwork\/([a-f0-9-]{36})$/);
  if (artworkRead && ["GET", "HEAD"].includes(request.method)) return readPlaylistArtwork(request, env, artworkRead[1]);
  if (/^\/v1\/(?:me\/)?playlist-artwork(?:\/|$)/.test(url.pathname)) return json({ code: "NOT_FOUND" }, 404);
  if (url.pathname === "/v1/client-policy" && ["GET", "HEAD"].includes(request.method)) {
    return new Response(request.method === "HEAD" ? null : JSON.stringify(clientPolicy(env.ORYVA_CLIENT_POLICY)), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=120" },
    });
  }
  if (url.pathname === "/health") {
    await initializeDatabase(env);
    return json({ service: "lane-share", database: true });
  }
  if (url.pathname === "/v1/shares" || /^\/(?:s|thumb|v1\/public\/(?:shares|playlists))\//.test(url.pathname) || url.pathname === "/v1/me/youtube-auth-state" || url.pathname === "/v1/me/youtube-auth/sign-out") await initializeDatabase(env);
  if (url.pathname === "/.well-known/assetlinks.json" && ["GET", "HEAD"].includes(request.method)) {
    const fingerprints = (env.ANDROID_SHA256_FINGERPRINTS || "").split(",").map(value => value.trim()).filter(Boolean);
    if (!fingerprints.length || fingerprints.some(value => !/^(?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$/.test(value))) return new Response("Android certificate fingerprint is not configured", { status: 503 });
    return new Response(request.method === "HEAD" ? null : JSON.stringify([{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "com.therikky.lane", sha256_cert_fingerprints: fingerprints } }]), { headers: { "content-type": "application/json", "cache-control": "public, max-age=300" } });
  }
  if (url.pathname === "/" && ["GET", "HEAD"].includes(request.method)) return new Response(request.method === "HEAD" ? null : '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lane — музыка рядом</title><style>body{background:#0d0d10;color:#eee;font:18px system-ui;display:grid;place-items:center;min-height:90vh;padding:24px}main{max-width:500px}a{color:#d6b4ff;line-height:2}p{color:#aaa;line-height:1.6}</style><main><h1>Lane</h1><p>Слушайте музыку и делитесь любимыми треками, альбомами, исполнителями и плейлистами.</p><a href="https://github.com/LaneMusicApp/lanes-app/releases/latest">Скачать Lane →</a></main></html>', { headers: { "content-type": "text/html; charset=utf-8" } });
  if (url.pathname === "/v1/shares" && request.method === "POST") return createShare(request, env);
  if (url.pathname === "/v1/shares") return json({ code: "METHOD_NOT_ALLOWED" }, 405);
  if (url.pathname === "/v1/me/youtube-auth-state") return request.method === "GET" ? youtubeAuthState(request, env) : json({ code: "METHOD_NOT_ALLOWED" }, 405);
  if (url.pathname === "/v1/me/youtube-auth/sign-out") return request.method === "POST" ? youtubeAuthState(request, env, true) : json({ code: "METHOD_NOT_ALLOWED" }, 405);
  const thumbnailMatch = url.pathname.match(/^\/thumb\/([A-Za-z0-9_-]{22})\.jpg$/);
  if (thumbnailMatch && ["GET", "HEAD"].includes(request.method)) return readThumbnail(request, env, thumbnailMatch[1]);
  const match = url.pathname.match(/^\/(s|v1\/public\/shares)\/([A-Za-z0-9_-]{22})$/);
  if (match && ["GET", "HEAD"].includes(request.method)) return readShare(request, env, match[2], match[1] === "s");
  const playlistMatch = url.pathname.match(/^\/v1\/public\/playlists\/([A-Za-z0-9_-]{8,100})$/);
  if (playlistMatch && request.method === "GET") return json(await publicPlaylist(env, playlistMatch[1]));
  // Never forward a malformed share request or let it reach an unrelated API route.
  if (/^\/v1\/(?:public\/(?:shares|playlists)|shares)(?:\/|$)/.test(url.pathname) || url.pathname.startsWith("/s/")) return json({ code: "NOT_FOUND" }, 404);
  if (!url.pathname.startsWith("/v1/")) return new Response("Not found", { status: 404 });
  // Existing Lane account/catalog API remains available through the same domain.
  // Its origin is fixed in configuration, never supplied by a visitor.
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.set("user-agent", identity.userAgent);
  const response = await fetch(new URL(url.pathname + url.search, accountOrigin(env)), { method: request.method, headers,
    body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body, redirect: "manual", signal: AbortSignal.timeout(45000) });
  return new Response(response.body, response);
}
export default {
  async fetch(request, env) {
    let response;
    try { response = await handle(request, env); }
    catch (cause) {
      const known = cause instanceof HttpError;
      response = json({ code: known ? cause.code : "SERVICE_UNAVAILABLE", message: known ? cause.message : "Lane sharing is temporarily unavailable." }, known ? cause.status : 503);
    }
    const result = new Response(response.body, response);
    result.headers.set("x-content-type-options", "nosniff");
    result.headers.set("access-control-allow-origin", "*");
    result.headers.set("access-control-allow-methods", "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS");
    result.headers.set("access-control-allow-headers", "Authorization,Content-Type,X-Request-Id,X-Client-Version,X-Platform,X-User-Id,X-User-Name,X-Session-Id,X-Liner-Signature,X-Liner-Timestamp,X-Liner-Nonce");
    if (!result.headers.has("cache-control")) result.headers.set("cache-control", "no-store");
    return result;
  },
};
