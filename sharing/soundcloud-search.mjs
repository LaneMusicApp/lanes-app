// Fixed, read-only public catalog relay. No user credentials or arbitrary URLs
// are accepted or forwarded. Cache the public web-client ID, not user data.
const home = "https://soundcloud.com";
const endpoint = "https://api-v2.soundcloud.com/search/tracks";
const scriptPattern = /src="((?:https:)?\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g;
const clientPattern = /client_id\s*[:=]\s*"([A-Za-z0-9]{32})"/;
let clientId, expires = 0, pending, retryAfter = 0;
async function discover() {
  const signal = AbortSignal.timeout(9000);
  const page = await fetch(home, { signal, redirect: "error", headers: { accept: "text/html" } });
  if (!page.ok) throw new Error("SoundCloud homepage unavailable");
  const scripts = [...(await page.text()).matchAll(scriptPattern)].map(m => new URL(m[1], home).href).reverse().slice(0, 12);
  for (let i = 0; i < scripts.length; i += 3) {
    const found = await Promise.all(scripts.slice(i, i + 3).map(async url => {
      try {
        const response = await fetch(url, { signal, redirect: "error" });
        return response.ok ? (await response.text()).match(clientPattern)?.[1] : undefined;
      } catch { return undefined; }
    }));
    if (found.some(Boolean)) return found.find(Boolean);
  }
  throw new Error("SoundCloud client ID unavailable");
}
async function getClientId(rejected) {
  if (rejected && clientId === rejected) { clientId = undefined; expires = 0; }
  if (clientId && Date.now() < expires) return clientId;
  if (Date.now() < retryAfter) throw new Error("SoundCloud discovery is cooling down");
  pending ??= discover().then(id => {
    clientId = id; expires = Date.now() + 60 * 60_000;
    return id;
  }).catch(error => { retryAfter = Date.now() + 30_000; throw error; }).finally(() => { pending = undefined; });
  return pending;
}
export async function searchSoundCloud(request) {
  const incoming = new URL(request.url);
  const query = (incoming.searchParams.get("q") || "").trim();
  const limit = Number(incoming.searchParams.get("limit") || 20);
  if (!query || query.length > 200 || !Number.isInteger(limit) || limit < 1 || limit > 30) {
    return Response.json({ code: "INVALID_INPUT" }, { status: 400 });
  }
  const lookup = id => {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ q: query, limit: String(limit), client_id: id }).toString();
    return fetch(url, { signal: AbortSignal.timeout(6000), redirect: "error", headers: { accept: "application/json" } });
  };
  try {
    let id = await getClientId();
    let response = await lookup(id);
    if ([401, 403].includes(response.status)) {
      const fresh = await getClientId(id);
      if (fresh !== id) response = await lookup(fresh);
    }
    if (!response.ok) return Response.json({ code: "SOUNDCLOUD_UNAVAILABLE" }, { status: response.status === 429 ? 429 : 502 });
    const data = await response.json();
    if (!Array.isArray(data?.collection)) throw new Error("Invalid search collection");
    // Only the requested page is returned; never forward provider headers or cookies.
    return Response.json({ collection: data.collection.slice(0, limit) }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "SOUNDCLOUD_UNAVAILABLE" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
