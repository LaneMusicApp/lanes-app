import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listLikedTracks: vi.fn(),
  getLikedTracksRevision: vi.fn(),
  getTrack: vi.fn(),
  getLikedSnapshot: vi.fn(async () => null as { tracks: { id: string; title: string }[]; revision: string } | null),
  getAuthSession: vi.fn(() => ({ accessToken: "test-token", user: { id: "test-user" }, authBackend: "legacy" })),
}));

vi.mock("@/shared/storage/linerDb", () => ({
  linerDb: { getLikedSnapshot: mocks.getLikedSnapshot, putLikedSnapshot: async () => undefined },
}));
vi.mock("@/shared/api", () => ({
  api: mocks,
  getAuthSession: mocks.getAuthSession,
  toClientTrack: (track: unknown) => track,
}));
vi.mock("@/shared/media/local/localTracks", () => ({
  listLikedLocalTracks: async () => [],
  localRecordToTrack: vi.fn(),
  onLocalTracksChange: vi.fn(),
}));
vi.mock("@/features/local/localLikesSync", () => ({ loadLocalLikes: async () => [] }));
vi.mock("@/features/local/localPlaylistTracks", () => ({ localEntryToTrack: vi.fn() }));

it("reloads recent favorites after a remote change and queues one reload behind an active request", async () => {
  vi.useFakeTimers();
  try {
    const { loadLikedTracks, likedTracksSnapshot } = await import("./useLikedTracks");
    const page = (...ids: string[]) => ({ items: ids.map((id) => ({ track: { id, title: id }, likedAt: 1 })), nextCursor: null });
    let finishRequest!: (result: ReturnType<typeof page>) => void;
    mocks.listLikedTracks
      .mockResolvedValueOnce(page("original"))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRequest = resolve; }))
      .mockResolvedValueOnce(page("newest"));

    await loadLikedTracks();
    window.dispatchEvent(new Event("library:changed"));
    expect(mocks.listLikedTracks).toHaveBeenCalledTimes(1);

    const remoteChange = () => window.dispatchEvent(new CustomEvent("library:changed", { detail: { remote: true } }));
    remoteChange();
    expect(mocks.listLikedTracks).toHaveBeenCalledTimes(2);
    remoteChange();
    remoteChange();
    expect(mocks.listLikedTracks).toHaveBeenCalledTimes(2);
    expect(likedTracksSnapshot().map(({ id }) => id)).toEqual(["original"]);

    finishRequest(page("original", "newest"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.listLikedTracks).toHaveBeenCalledTimes(3);
    expect(likedTracksSnapshot().map(({ id }) => id)).toEqual(["newest"]);
  } finally {
    vi.useRealTimers();
  }
});

it("recovers ID-only favorites and keeps their saved date and order", async () => {
  const { loadLikedTracks, likedTracksSnapshot } = await import("./useLikedTracks");
  const page = {
    items: [
      { track: { id: "complete", title: "Already there" }, likedAt: 3 },
      { track: { id: "missing", title: "" }, likedAt: 2 },
      { track: { id: "unavailable", title: "" }, likedAt: 1 },
    ],
    nextCursor: null,
  };
  mocks.listLikedTracks.mockResolvedValue(page);
  mocks.getTrack
    .mockResolvedValueOnce({ id: "canonical", title: "Recovered", artists: "Artist", coverUrl: "https://example.com/cover.jpg" })
    .mockRejectedValue(new Error("Unavailable"));

  await loadLikedTracks(true);

  expect(mocks.getTrack.mock.calls).toEqual([["missing"], ["unavailable"]]);
  expect(likedTracksSnapshot()).toMatchObject([
    { id: "complete", title: "Already there", likedAt: 3 },
    { id: "missing", title: "Recovered", artists: "Artist", coverUrl: "https://example.com/cover.jpg", likedAt: 2 },
    { id: "unavailable", title: "", likedAt: 1 },
  ]);

  mocks.getTrack.mockClear();
  await loadLikedTracks(true);
  expect(mocks.getTrack.mock.calls).toEqual([["unavailable"]]);
  expect(likedTracksSnapshot().find(({ id }) => id === "missing")?.title).toBe("Recovered");
});

it("uses the saved snapshot for an unchanged revision and fetches fresh pages after deletion", async () => {
  const { loadLikedTracks, likedTracksSnapshot } = await import("./useLikedTracks");
  mocks.listLikedTracks.mockClear();
  mocks.getAuthSession.mockReturnValue({ accessToken: "token", user: { id: "revision-user" }, authBackend: "hyprr" });
  mocks.getLikedSnapshot.mockResolvedValueOnce({ revision: "5", tracks: [{ id: "saved", title: "Saved track" }] });
  mocks.getLikedTracksRevision
    .mockResolvedValueOnce({ revision: "5", localLikesDescription: null })
    .mockResolvedValueOnce({ revision: "6", localLikesDescription: null });
  mocks.listLikedTracks.mockResolvedValueOnce({ items: [], nextCursor: null });

  await loadLikedTracks();
  expect(mocks.listLikedTracks).not.toHaveBeenCalled();
  expect(likedTracksSnapshot().map(track => track.id)).toEqual(["saved"]);

  await loadLikedTracks(true);
  expect(mocks.listLikedTracks).toHaveBeenCalledExactlyOnceWith(100, undefined, true);
  expect(likedTracksSnapshot()).toEqual([]);
});
