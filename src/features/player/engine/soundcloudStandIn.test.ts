import { describe, expect, it, vi } from "vitest";
import { findSoundCloudStandIns } from "./soundcloudStandIn";
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/shared/media/soundcloud", () => ({ fetchSoundCloudApi: mocks.fetch, soundCloudTrackId: (id: number) => `sc:${id}` }));
vi.mock("@/shared/platform/diag", () => ({ diag: () => {} }));
const base = { title: "Test Song", user: { username: "Artist" }, duration: 180000, full_duration: 180000, policy: "ALLOW", streamable: true };
describe("SoundCloud alternative search", () => {
  it("ranks compatible matches and excludes known unplayable, preview and wrong tracks", async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ collection: [
      { ...base, id: 1, media: { transcodings: [] } },
      { ...base, id: 2, streamable: false },
      { ...base, id: 3, policy: "SNIP" },
      { ...base, id: 4, title: "Completely Different" },
      { ...base, id: 5, duration: 179000, full_duration: 180000 },
      { ...base, id: 6 },
      { ...base, id: 6 },
      { ...base, id: 7 },
      { ...base, id: 8 },
    ] })));
    expect(await findSoundCloudStandIns({ id: "track", title: "Test Song", artists: "Artist", durationMs: 180000 })).toEqual(["sc:6", "sc:7", "sc:8"]);
  });
});
