import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSoundCloudApi, fetchSoundCloudArtist } from "./soundcloudApi";
import { soundcloudCatalog } from "./soundcloudCatalog";
const mocks = vi.hoisted(() => ({ clientId: vi.fn(), refresh: vi.fn(), remember: vi.fn() }));
vi.mock("./soundcloudClientId", () => ({
  getSoundCloudClientId: mocks.clientId, refreshSoundCloudClientId: mocks.refresh, rememberSoundCloudClientId: mocks.remember,
}));
vi.mock("@/shared/api/baseUrl", () => ({ getApiBaseUrl: () => "https://lane-app.site" }));
const proxy = "https://lane-app.site/v1/public/soundcloud/search/tracks";
describe("SoundCloud search transport", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { protocol: "https:" }, isSecureContext: true, Capacitor: { isNativePlatform: () => true } });
    mocks.clientId.mockReset().mockResolvedValue("0123456789abcdefghijABCDEFGHIJKL");
  });
  afterEach(() => vi.unstubAllGlobals());
  it("uses the working public relay on mobile before client-ID discovery", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ collection: [{ id: 1 }] }));
    vi.stubGlobal("fetch", fetch);
    const res = await fetchSoundCloudApi("/search/tracks", { q: "song", limit: "20" });
    expect(await res.json()).toEqual({ collection: [{ id: 1 }] });
    expect(fetch.mock.calls[0][0]).toBe(proxy + "?q=song&limit=20");
    expect(mocks.clientId).not.toHaveBeenCalled();
  });
  it("tries direct provider if the relay is unavailable", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockResolvedValueOnce(Response.json({ collection: [{ id: 1 }] }));
    vi.stubGlobal("fetch", fetch);
    expect((await fetchSoundCloudApi("/search/tracks", { q: "song" })).ok).toBe(true);
    expect(fetch.mock.calls[1][0]).toContain("https://api-v2.soundcloud.com/search/tracks?");
  });
  it("fetches the full artist page through the relay without direct discovery", async () => {
    const payload = { user: { id: 1736757242, username: "Kuztall" }, topTracks: [], uploads: [], releases: [] };
    const fetch = vi.fn().mockResolvedValue(Response.json(payload));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchSoundCloudArtist("1736757242")).toEqual(payload);
    expect(fetch.mock.calls[0][0]).toBe("https://lane-app.site/v1/public/soundcloud/artists/1736757242");
    expect(mocks.clientId).not.toHaveBeenCalled();
  });
  it("opens a real-shaped mobile artist catalogue from the relay alone", async () => {
    const user = { id: 1736757242, username: "Kuztall", description: "get ya face off" };
    const track = { id: 123, title: "Nightmare", duration: 172000, user, artwork_url: "https://i1.sndcdn.com/artworks-example-large.jpg" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ user, topTracks: [track], uploads: [track], releases: [] })));
    const result = await soundcloudCatalog.getArtist("sc_user_1736757242");
    expect(result).toMatchObject({ id: "sc_user_1736757242", name: "Kuztall", bio: "get ya face off", tracks: [{ id: "sc:123", title: "Nightmare" }] });
    expect(result.cover?.url).toContain("artworks-example");
    expect(mocks.clientId).not.toHaveBeenCalled();
  });
  it("rejects a mismatched account", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ user: { id: 123 }, topTracks: [], uploads: [], releases: [] })));
    await expect(fetchSoundCloudArtist("1736757242")).rejects.toThrow("Invalid SoundCloud artist response");
  });
  it("keeps desktop direct search and falls back when discovery fails", async () => {
    vi.stubGlobal("window", { location: { protocol: "https:" }, isSecureContext: true, linerElectron: true });
    mocks.clientId.mockRejectedValueOnce(new Error("offline"));
    const fetch = vi.fn().mockResolvedValue(Response.json({ collection: [] }));
    vi.stubGlobal("fetch", fetch);
    expect((await fetchSoundCloudApi("/search/tracks", { q: "song" })).ok).toBe(true);
    expect(fetch.mock.calls[0][0]).toBe(proxy + "?q=song");
  });
});
