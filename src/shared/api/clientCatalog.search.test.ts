import { beforeEach, describe, expect, it, vi } from "vitest";
import { clientCatalog } from "./clientCatalog";
const mocks = vi.hoisted(() => ({ yt: vi.fn(), sc: vi.fn(), audius: vi.fn() }));
vi.mock("@/shared/media/innertube", () => ({ innertubeCatalog: { search: mocks.yt } }));
vi.mock("@/shared/media/soundcloud", () => ({ isSoundCloudCatalogId: () => false, isSoundCloudUrl: () => false, soundcloudCatalog: { search: mocks.sc } }));
vi.mock("@/shared/media/audius", () => ({ isAudiusId: () => false, audiusCatalog: { search: mocks.audius } }));
vi.mock("@/shared/media/innertube/appleReleaseCatalog", () => ({ appleArtistIdFromUrl: () => undefined, isAppleArtistId: () => false, isAppleReleaseId: () => false, searchAppleArtists: vi.fn() }));
const track = (id: string) => ({ id, title: "Test", artists: [{ id: "artist", name: "Artist" }], durationMs: 120000, type: "track" as const });
describe("combined music search", () => {
  beforeEach(() => {
    mocks.yt.mockReset().mockResolvedValue(Array.from({ length: 10 }, (_, i) => track("yt" + i)));
    mocks.sc.mockReset().mockResolvedValue([track("sc:123")]);
    mocks.audius.mockReset().mockResolvedValue([]);
  });
  it("includes SoundCloud even if YouTube has many exact matches", async () => {
    const result = await clientCatalog.search("Test", "all", vi.fn());
    expect(mocks.sc).toHaveBeenCalledWith("Test", 15);
    expect(result.items.map(item => item.id)).toContain("sc:123");
  });
  it("keeps SoundCloud when the YouTube and legacy catalogs fail", async () => {
    mocks.yt.mockRejectedValue(new Error("offline"));
    const result = await clientCatalog.search("Test", "all", async () => { throw new Error("offline"); });
    expect(result.items.map(item => item.id)).toEqual(["sc:123"]);
  });
  it("keeps YouTube results even when SoundCloud is unavailable", async () => {
    mocks.sc.mockRejectedValue(new Error("offline"));
    expect((await clientCatalog.search("Test", "all", vi.fn())).items).toHaveLength(10);
  });
});
