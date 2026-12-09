// Fixed, read-only public catalog relay. No user credentials or arbitrary URLs
// are accepted or forwarded. Cache the public web-client ID, not user data.
const home = "https://soundcloud.com";
const endpoint = "https://api-v2.soundcloud.com/search/tracks";
const scriptPattern = /src="((?:https:)?\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g;
const clientPattern = /client_id\s*[:=]\s*"([A-Za-z0-9]{32})"/;
let clientId, expires = 0, pending, retryAfter = 0;
class UpstreamError extends Error {
  constructor(stage) { super(stage); this.stage = stage; }
}
// Allow only ordinary canonical redirects on the expected upstream origin.
// Never follow a redirect to another host or another API endpoint.
async function upstream(url, init, stage, allow = () => true) {
  const original = new URL(url);
  let current = original;
  for (let i = 0; i < 3; i++) {
    let response;
    try { response = await fetch(current, { ...init, redirect: "manual" }); }
    catch { throw new UpstreamError(`${stage}_network`); }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    let next;
    try { next = location && new URL(location, current); } catch { /* malformed redirect */ }
    if (!next || next.origin !== original.origin || next.username || next.password || !allow(next)) throw new UpstreamError(`${stage}_redirect`);
    current = next;
  }
  throw new UpstreamError(`${stage}_redirect`);
}
async function discover() {
  const signal = AbortSignal.timeout(9000);
  const page = await upstream(home, { signal, headers: { accept: "text/html,application/xhtml+xml" } }, "homepage");
  if (!page.ok) throw new UpstreamError(`homepage_http_${page.status}`);
  const scripts = [...(await page.text()).matchAll(scriptPattern)].map(m => new URL(m[1], home).href).reverse().slice(0, 12);
  if (!scripts.length) throw new UpstreamError("homepage_no_assets");
  let assetFailure;
  for (let i = 0; i < scripts.length; i += 3) {
    const found = await Promise.all(scripts.slice(i, i + 3).map(async url => {
      try {
        const response = await upstream(url, { signal }, "asset", next => /^\/assets\/[^/]+\.js$/.test(next.pathname));
        if (!response.ok) { assetFailure = `asset_http_${response.status}`; return undefined; }
        return (await response.text()).match(clientPattern)?.[1];
      } catch (error) { assetFailure = error instanceof UpstreamError ? error.stage : "asset_read"; return undefined; }
    }));
    if (found.some(Boolean)) return found.find(Boolean);
  }
  throw new UpstreamError(assetFailure || "asset_no_client_id");
}
async function getClientId(rejected) {
  if (rejected && clientId === rejected) { clientId = undefined; expires = 0; }
  if (clientId && Date.now() < expires) return clientId;
  if (Date.now() < retryAfter) throw new UpstreamError("discovery_cooldown");
  pending ??= discover().then(id => {
    clientId = id; expires = Date.now() + 60 * 60_000;
    return id;
  }).catch(error => { retryAfter = Date.now() + 30_000; throw error; }).finally(() => { pending = undefined; });
  return pending;
}
async function catalogLookup(path, params, id) {
  const url = new URL(path, endpoint);
  url.search = new URLSearchParams({ ...params, client_id: id }).toString();
  return upstream(url, { signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } }, "search", next => next.pathname === url.pathname);
}
async function lookupWithRefresh(path, params, id) {
  let response = await catalogLookup(path, params, id);
  if ([401, 403].includes(response.status)) {
    const fresh = await getClientId(id);
    if (fresh !== id) response = await catalogLookup(path, params, fresh);
  }
  return response;
}
function relayError(error) {
  const stage = error instanceof UpstreamError ? error.stage : "upstream_read";
  return Response.json({ code: "SOUNDCLOUD_UNAVAILABLE", stage }, { status: 503, headers: { "cache-control": "no-store" } });
}
// Numeric public artist IDs only. One request fetches the complete page so a
// cold mobile request does not need to discover the provider's client ID four times.
export async function soundCloudArtist(request, userId) {
  if (!/^\d{1,20}$/.test(userId)) return Response.json({ code: "INVALID_INPUT" }, { status: 400 });
  const prefix = `/users/${userId}`;
  try {
    const id = await getClientId();
    const userResponse = await lookupWithRefresh(prefix, {}, id);
    if (!userResponse.ok) return Response.json({ code: "SOUNDCLOUD_UNAVAILABLE" }, { status: userResponse.status === 404 ? 404 : userResponse.status === 429 ? 429 : 502 });
    const user = await userResponse.json();
    if (String(user?.id) !== userId) throw new UpstreamError("artist_invalid_response");
    const collection = async (suffix, limit) => {
      try {
        const response = await lookupWithRefresh(`${prefix}/${suffix}`, { limit: String(limit), linked_partitioning: "1" }, id);
        if (!response.ok) return [];
        const data = await response.json();
        return Array.isArray(data?.collection) ? data.collection.slice(0, limit) : [];
      } catch { return []; }
    };
    const [topTracks, uploads, releases] = await Promise.all([collection("toptracks", 10), collection("tracks", 50), collection("albums", 50)]);
    return Response.json({ user, topTracks, uploads, releases }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return relayError(error); }
}
export async function searchSoundCloud(request) {
  const incoming = new URL(request.url);
  const query = (incoming.searchParams.get("q") || "").trim();
  const limit = Number(incoming.searchParams.get("limit") || 20);
  if (!query || query.length > 200 || !Number.isInteger(limit) || limit < 1 || limit > 30) {
    return Response.json({ code: "INVALID_INPUT" }, { status: 400 });
  }
  try {
    const id = await getClientId();
    const response = await lookupWithRefresh("/search/tracks", { q: query, limit: String(limit) }, id);
    if (!response.ok) return Response.json({ code: "SOUNDCLOUD_UNAVAILABLE" }, { status: response.status === 429 ? 429 : 502 });
    const data = await response.json();
    if (!Array.isArray(data?.collection)) throw new UpstreamError("search_invalid_response");
    // Only the requested page is returned; never forward provider headers or cookies.
    return Response.json({ collection: data.collection.slice(0, limit) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return relayError(error); }
}
