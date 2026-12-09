import { test, mock } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.mjs";
const url = "https://lane-app.site/v1/public/soundcloud/search/tracks";
test("SoundCloud search relay validates arguments, uses fixed upstream and caches discovery", async t => {
  const calls = [];
  const fetch = mock.method(globalThis, "fetch", async (input, init) => {
    const target = new URL(input);
    calls.push(target);
    assert.equal(new Headers(init.headers).get("authorization"), null);
    if (target.hostname === "soundcloud.com" && target.pathname === "/") return new Response(null, { status: 302, headers: { location: "/discover" } });
    if (target.hostname === "soundcloud.com") return new Response('<script src="https://a-v2.sndcdn.com/assets/test.js"></script>');
    if (target.hostname === "a-v2.sndcdn.com") return new Response('client_id:"0123456789abcdefghijABCDEFGHIJKL"');
    assert.equal(target.origin, "https://api-v2.soundcloud.com");
    assert.equal(target.pathname, "/search/tracks");
    assert.equal(target.searchParams.get("q"), "музыка");
    assert.equal(target.searchParams.get("limit"), "2");
    return Response.json({ collection: [{ id: 1 }, { id: 2 }, { id: 3 }], next_href: "private" });
  });
  t.after(() => fetch.mock.restore());
  assert.equal((await worker.fetch(new Request(url + "?q=&limit=99"), {})).status, 400);
  assert.equal((await worker.fetch(new Request(url, { method: "POST" }), {})).status, 405);
  const search = async () => worker.fetch(new Request(url + "?q=" + encodeURIComponent("музыка") + "&limit=2", { headers: { authorization: "Bearer not-forwarded" } }), {});
  const res = await search();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { collection: [{ id: 1 }, { id: 2 }] });
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal((await search()).status, 200);
  assert.equal(calls.filter(target => target.hostname === "soundcloud.com").length, 2);
  assert.equal(calls.filter(target => target.hostname === "api-v2.soundcloud.com").length, 2);
});


test("SoundCloud relay rejects redirects to other origins and returns only a bounded diagnostic stage", async t => {
  const { searchSoundCloud } = await import("./soundcloud-search.mjs?redirect-test");
  const fetch = mock.method(globalThis, "fetch", async () => new Response(null, { status: 302, headers: { location: "https://example.test/" } }));
  t.after(() => fetch.mock.restore());
  const res = await searchSoundCloud(new Request(url + "?q=nightmare&limit=2"));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { code: "SOUNDCLOUD_UNAVAILABLE", stage: "homepage_redirect" });
  assert.equal(fetch.mock.callCount(), 1);
});


test("artist relay returns the exact public account and its bounded catalogue without credentials", async t => {
  const fetch = mock.method(globalThis, "fetch", async (input, init) => {
    const target = new URL(input);
    assert.equal(target.origin, "https://api-v2.soundcloud.com");
    assert.equal(new Headers(init.headers).get("authorization"), null);
    assert.equal(target.searchParams.get("client_id"), "0123456789abcdefghijABCDEFGHIJKL");
    if (target.pathname === "/users/1736757242") return Response.json({ id: 1736757242, username: "Kuztall" });
    assert.match(target.pathname, /^\/users\/1736757242\/(toptracks|tracks|albums)$/);
    if (target.pathname.endsWith("/albums")) return new Response("", { status: 503 });
    return Response.json({ collection: [{ id: 1 }] });
  });
  t.after(() => fetch.mock.restore());
  const artistUrl = "https://lane-app.site/v1/public/soundcloud/artists/1736757242";
  const res = await worker.fetch(new Request(artistUrl, { headers: { authorization: "Bearer private" } }), {});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { id: 1736757242, username: "Kuztall" }, topTracks: [{ id: 1 }], uploads: [{ id: 1 }], releases: [] });
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal((await worker.fetch(new Request(artistUrl, { method: "POST" }), {})).status, 405);
  assert.equal(fetch.mock.callCount(), 4);
});
