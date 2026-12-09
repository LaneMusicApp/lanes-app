import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePlaylistsList, useOwnedPlaylistPinCovers, notifyLibraryChanged, registerImportedPlaylist, evictPlaylistFromCache } from "./usePlaylists";
import { useExternalItems } from "./useExternalItems";
import { removeLibraryPlaylist } from "../services/removeLibraryPlaylist";
import { isPlaylistRemoved } from "../services/playlistRemovals";

const mocks = vi.hoisted(() => ({
  api: { listPlaylists: vi.fn(), getUserPlaylist: vi.fn(), listSavedCollections: vi.fn(), deletePlaylist: vi.fn(), removeCollection: vi.fn() },
  getPlaylistCover: vi.fn(),
}));
vi.mock("@/shared/api", () => ({
  api: mocks.api, getAuthSession: () => ({ accessToken: "token", user: { id: "listener" } }),
  ApiError: class extends Error {}, mediaUrl: (url: string) => url, toClientTrack: (track: unknown) => track,
}));
vi.mock("../services/playlistCovers", () => ({ compactPlaylistCover: vi.fn(), getCustomPlaylistCover: () => null, getPlaylistCover: mocks.getPlaylistCover, rememberServerCover: vi.fn() }));
vi.mock("../services/playlistCoverMarker", () => ({ canSyncCoverMarker: () => false, readCoverMarker: () => null, readLocalEntries: () => [], withCoverMarker: vi.fn(), withLocalEntries: vi.fn() }));
vi.mock("../services/import/importedPlaylistMeta", () => ({ getImportedPlaylistMeta: () => null }));
vi.mock("@/features/local/localLikesSync", () => ({ isLocalLikesPlaylist: () => false }));
vi.mock("@/features/local/localPlaylistTracks", () => ({ buildLocalPlaylistEntry: vi.fn(), localEntrySnapshot: vi.fn(), localEntryToTrack: vi.fn() }));
vi.mock("@/shared/platform/native", () => ({ isNativeApp: () => false }));

const playlist = { id: "playlist", title: "Playlist", updatedAt: "2026-11-21", createdAt: "2026-11-21", revision: 1 };
const saved = { playlist: { ...playlist, cover: { url: "https://example.test/cover.jpg" } } };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let owned: string[] = [];
let external: string[] = [];
function Library() {
  owned = usePlaylistsList().data.playlists.map(item => item.id);
  external = useExternalItems("playlist").data.map(item => item.id);
  return <div>{owned.join(",")}|{external.join(",")}</div>;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.getPlaylistCover.mockReturnValue(undefined);
  mocks.api.listPlaylists.mockResolvedValue({ items: [playlist] });
  mocks.api.listSavedCollections.mockResolvedValue({ items: [saved] });
  mocks.api.getUserPlaylist.mockResolvedValue({ playlist, items: [] });
  mocks.api.deletePlaylist.mockResolvedValue(undefined);
  mocks.api.removeCollection.mockResolvedValue(undefined);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<Library />));
  await act(async () => notifyLibraryChanged());
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it("restores and updates local artwork for existing sidebar pins without repinning or polling", async () => {
  let artwork: ReadonlyMap<string, string> = new Map();
  function Pins({ enabled }: { enabled: boolean }) {
    artwork = useOwnedPlaylistPinCovers(enabled ? [playlist.id] : []);
    return null;
  }
  const first = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E";
  const second = "data:image/webp;base64,AAAA";
  await act(async () => root.render(<Pins enabled={false} />));
  expect(artwork.size).toBe(0);
  mocks.getPlaylistCover.mockImplementation((id: string) => id === playlist.id ? first : undefined);
  mocks.api.listPlaylists.mockClear();
  await act(async () => root.render(<Pins enabled />));
  expect(artwork.get(playlist.id)).toBe(first);
  expect(mocks.api.listPlaylists).not.toHaveBeenCalled();

  mocks.getPlaylistCover.mockReturnValue(second);
  await act(async () => notifyLibraryChanged());
  expect(artwork.get(playlist.id)).toBe(second);
  mocks.api.listPlaylists.mockClear();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(mocks.api.listPlaylists).not.toHaveBeenCalled();
});

it("does not resurrect a deleted playlist from stale owned or saved list responses", async () => {
  expect(owned).toEqual(["playlist"]);
  expect(external).toEqual(["playlist"]);
  const staleOwned = deferred<{ items: typeof playlist[] }>();
  const staleSaved = deferred<{ items: typeof saved[] }>();
  mocks.api.listPlaylists.mockImplementationOnce(() => staleOwned.promise);
  mocks.api.listSavedCollections.mockImplementationOnce(() => staleSaved.promise);
  await act(async () => notifyLibraryChanged());

  await act(async () => {
    await removeLibraryPlaylist("playlist", true);
    mocks.api.listPlaylists.mockResolvedValue({ items: [] });
    mocks.api.listSavedCollections.mockResolvedValue({ items: [] });
    notifyLibraryChanged();
  });
  expect(owned).toEqual([]);
  expect(external).toEqual([]);
  expect(isPlaylistRemoved("playlist")).toBe(true);

  const reads = mocks.api.listPlaylists.mock.calls.length;
  await act(async () => staleOwned.resolve({ items: [playlist] }));
  expect(mocks.api.listPlaylists.mock.calls.length).toBe(reads + 1);
  expect(owned).toEqual([]);
  // Both fresh lists confirmed absence, so the temporary barrier can be retired.
  expect(isPlaylistRemoved("playlist")).toBe(false);
  await act(async () => staleSaved.resolve({ items: [saved] }));
  expect(external).toEqual([]);
  expect(owned).toEqual([]);
});

it("restores the cached playlist immediately when deletion is rejected", async () => {
  const deletion = deferred<void>();
  mocks.api.deletePlaylist.mockImplementationOnce(() => deletion.promise);
  const error = new Error("Server refused deletion");
  let result!: Promise<unknown>;
  await act(async () => {
    result = removeLibraryPlaylist("playlist", true).catch(value => value);
  });
  expect(owned).toEqual([]);
  expect(external).toEqual([]);
  await act(async () => { deletion.reject(error); await result; });
  expect(await result).toBe(error);
  expect(owned).toEqual(["playlist"]);
  expect(external).toEqual(["playlist"]);
});

it("shows a listed import before an unrelated playlist preview finishes", async () => {
  const pending = deferred<{ playlist: typeof playlist; items: [] }>();
  const imported = { ...playlist, id: "spotify-import", title: "Spotify playlist" };
  mocks.api.listPlaylists.mockResolvedValue({ items: [playlist, imported] });
  mocks.api.getUserPlaylist.mockImplementationOnce(() => pending.promise);
  await act(async () => notifyLibraryChanged());
  expect(owned).toContain("spotify-import");
  await act(async () => pending.resolve({ playlist: imported, items: [] }));
});

it("keeps a saved import visible when the next list response predates its creation", async () => {
  const stale = deferred<{ items: typeof playlist[] }>();
  mocks.api.listPlaylists.mockImplementationOnce(() => stale.promise);
  await act(async () => notifyLibraryChanged());
  await act(async () => registerImportedPlaylist(
    { ...playlist, id: "spotify-import", isPublic: false },
    [{ id: "song", title: "Song", artists: [], durationMs: 1000 }],
    "liner:listener",
  ));
  expect(owned).toContain("spotify-import");
  await act(async () => stale.resolve({ items: [playlist] }));
  expect(owned).toContain("spotify-import");
  await act(async () => evictPlaylistFromCache("spotify-import"));
});

it("coalesces focus and visibility refreshes and skips token rotations and catalog likes", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.useFakeTimers();
  try {
    mocks.api.listPlaylists.mockClear();
    await act(async () => {
      notifyLibraryChanged("likes");
      window.dispatchEvent(new Event("auth:changed"));
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.api.listPlaylists).not.toHaveBeenCalled();

    vi.setSystemTime(Date.now() + 5 * 60_000);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.api.listPlaylists).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    visibility.mockRestore();
  }
});
