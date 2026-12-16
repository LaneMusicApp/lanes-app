import { beforeEach, expect, it, vi } from "vitest";
import type { ApiUserPlaylistItem, Track } from "@/shared/contracts";
import { ApiError } from "@/shared/api";
import { addPlaylistSelection, playlistAddErrorDetails } from "./addPlaylistSelection";
import { forgetPlaylistWriteReceipt } from "./playlistWriteReceipts";

const mocks = vi.hoisted(() => ({ get: vi.fn(), one: vi.fn(), bulk: vi.fn(), publish: vi.fn(), notify: vi.fn(), localEntry: vi.fn(), owner: "liner:user", cacheDelete: vi.fn() }));
vi.mock("@/shared/api", () => ({
  ApiError: class extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } },
  api: { getUserPlaylist: mocks.get, addPlaylistTrack: mocks.one, addPlaylistTrackSnapshots: mocks.bulk },
}));
vi.mock("@/shared/api/pendingWrites", () => ({ trackPendingWrite: (p: Promise<unknown>) => p }));
vi.mock("@/shared/cache/queryCache", () => ({ queryCache: { delete: mocks.cacheDelete } }));
vi.mock("../hooks/usePlaylists", () => ({ notifyLibraryChanged: mocks.notify, publishVerifiedPlaylist: mocks.publish }));
vi.mock("./playlistRemovals", () => ({ playlistLibraryOwner: () => mocks.owner }));
vi.mock("@/features/local/localPlaylistTracks", () => ({ buildLocalPlaylistEntry: mocks.localEntry, localEntrySnapshot: (entry: Track) => entry }));
vi.mock("./playlistCoverMarker", () => ({ readLocalEntries: () => [] }));
const song = (id: string): Track => ({ id, title: id, artists: [], durationMs: 1000 });
const item = (track: Track, position = 0): ApiUserPlaylistItem => ({ id: "item:" + track.id, position, addedAt: "2026-12-17", track });
const response = (items: ApiUserPlaylistItem[] = []) => ({ playlist: { id: "target", title: "Playlist", revision: 1 }, items });
beforeEach(() => {
  vi.resetAllMocks(); mocks.owner = "liner:user"; forgetPlaylistWriteReceipt(mocks.owner, "target");
  mocks.get.mockResolvedValue(response());
  mocks.one.mockImplementation(async (_id, _trackId, track) => item(track));
  mocks.bulk.mockImplementation(async (_id, tracks: Track[]) => ({ items: tracks.map(item), added: tracks.length, rejected: 0 }));
});
it("shows server-confirmed tracks immediately through a stale GET and skips repeat writes", async () => {
  const tracks = [song("a"), song("b"), song("a")];
  await expect(addPlaylistSelection("target", tracks)).resolves.toBe(2);
  expect(mocks.one).toHaveBeenCalledTimes(2);
  expect(mocks.publish.mock.lastCall?.[0].items.map((r: ApiUserPlaylistItem) => r.track.id)).toEqual(["a", "b"]);
  await expect(addPlaylistSelection("target", tracks)).resolves.toBe(0);
  expect(mocks.one).toHaveBeenCalledTimes(2);
});
it("uses the actual canonical row returned by a successful single write", async () => {
  mocks.one.mockResolvedValueOnce(item(song("canonical")));
  await expect(addPlaylistSelection("target", [song("requested")])).resolves.toBe(1);
  expect(mocks.publish.mock.lastCall?.[0].items[0].track.id).toBe("canonical");
});
it("accepts exact write receipts if the follow-up GET fails", async () => {
  mocks.get.mockResolvedValueOnce(response()).mockRejectedValueOnce(new Error("network"));
  await expect(addPlaylistSelection("target", [song("a")])).resolves.toBe(1);
  expect(mocks.publish.mock.lastCall?.[0].items).toHaveLength(1);
});
it("does not mistake a count-only acknowledgement for persistence or retry blindly", async () => {
  mocks.one.mockResolvedValue({});
  await expect(addPlaylistSelection("target", [song("a")])).rejects.toMatchObject({ stage: "VERIFY_MISSING", confirmed: 0 });
  expect(mocks.bulk).not.toHaveBeenCalled();
  expect(mocks.publish.mock.lastCall?.[0].items).toEqual([]);
});
it("supports a larger batch and preserves exact rows", async () => {
  const tracks = Array.from({ length: 10 }, (_, i) => song("t" + i));
  await expect(addPlaylistSelection("target", tracks)).resolves.toBe(10);
  expect(mocks.bulk).toHaveBeenCalledTimes(1); expect(mocks.one).not.toHaveBeenCalled();
});
it("falls back once after an explicit compatible write rejection", async () => {
  mocks.one.mockRejectedValueOnce(new ApiError(400, "incompatible"));
  await expect(addPlaylistSelection("target", [song("a")])).resolves.toBe(1);
  expect(mocks.bulk).toHaveBeenCalledOnce();
});
it("does not retry a server failure, and exposes safe diagnostic metadata", async () => {
  mocks.one.mockRejectedValueOnce(new ApiError(503, "internal text"));
  const error = await addPlaylistSelection("target", [song("a")]).catch(e => e);
  expect(playlistAddErrorDetails(error).description).toContain("HTTP 503");
  expect(mocks.bulk).not.toHaveBeenCalled();
});
it("does not publish another account's results if the active account changes", async () => {
  mocks.one.mockImplementationOnce(async () => { mocks.owner = "liner:other"; return item(song("a")); });
  await expect(addPlaylistSelection("target", [song("a")])).rejects.toMatchObject({ status: 401 });
  expect(mocks.publish).not.toHaveBeenCalled();
});
