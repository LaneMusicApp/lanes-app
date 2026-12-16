import { api, ApiError } from "@/shared/api";
import { trackPendingWrite } from "@/shared/api/pendingWrites";
import { queryCache } from "@/shared/cache/queryCache";
import type { Track } from "@/shared/contracts";
import { isLocalTrackId } from "@/shared/media/local/localTracks";
import { buildLocalPlaylistEntry, localEntrySnapshot } from "@/features/local/localPlaylistTracks";
import { readLocalEntries } from "./playlistCoverMarker";
import { notifyLibraryChanged, publishVerifiedPlaylist } from "../hooks/usePlaylists";
import { playlistLibraryOwner } from "./playlistRemovals";
import { mergePlaylistWriteReceipts, rememberPlaylistWriteReceipt } from "./playlistWriteReceipts";

type PlaylistResponse = Awaited<ReturnType<typeof api.getUserPlaylist>>;
type SelectionStage = "READ_BEFORE" | "WRITE" | "READ_AFTER" | "VERIFY_MISSING";

export class PlaylistSelectionError extends Error {
  constructor(
    public readonly stage: SelectionStage,
    public readonly selected: number,
    public readonly confirmed?: number,
    cause?: unknown,
  ) {
    super(stage === "VERIFY_MISSING"
      ? `Could not confirm ${selected - (confirmed ?? 0)} of ${selected} selected tracks.`
      : `Playlist selection failed at ${stage}.`, { cause });
    this.name = "PlaylistSelectionError";
  }
}

export function playlistAddErrorDetails(error: unknown) {
  const selection = error instanceof PlaylistSelectionError ? error : undefined;
  const underlying = selection ? selection.cause : error;
  const apiError = underlying instanceof ApiError ? underlying : undefined;
  const code = apiError?.code && /^[A-Z0-9_-]{1,60}$/i.test(apiError.code) ? apiError.code : undefined;
  const parts = [
    apiError ? `HTTP ${apiError.status}` : undefined,
    code,
    selection?.stage,
    selection?.confirmed !== undefined ? `${selection.confirmed}/${selection.selected}` : undefined,
  ].filter(Boolean);
  return { description: parts.join(" · ") || undefined, requestId: apiError?.requestId };
}
function playlistTrackIds({ items, playlist }: PlaylistResponse) {
  return new Set([...items.map(({ track }) => track.id), ...readLocalEntries(playlist.description).map(entry => entry.id)]);
}
export async function addPlaylistSelection(playlistId: string, tracks: Track[]): Promise<number> {
  const owner = playlistLibraryOwner();
  const assertOwner = () => {
    if (!owner || playlistLibraryOwner() !== owner) throw new ApiError(401, "Account changed.");
  };
  return trackPendingWrite((async () => {
    assertOwner();
    let initial: PlaylistResponse;
    try {
      initial = await api.getUserPlaylist(playlistId);
    } catch (error) {
      throw new PlaylistSelectionError("READ_BEFORE", tracks.length, undefined, error);
    }
    assertOwner();
    let latestRaw = initial;
    initial = mergePlaylistWriteReceipts(owner, playlistId, initial);
    const ids = playlistTrackIds(initial);
    const missing: Track[] = [];
    for (const track of tracks) {
      if (!track.id || ids.has(track.id)) continue;
      ids.add(track.id);
      if (!isLocalTrackId(track.id)) {
        missing.push(track);
        continue;
      }
      const entry = await buildLocalPlaylistEntry(track.id);
      if (!entry) throw new ApiError(404, "Local track was not found.");
      missing.push(localEntrySnapshot(entry));
    }
    if (!missing.length) {
      assertOwner();
      publishVerifiedPlaylist(initial, owner);
      return 0;
    }
    const acknowledged = new Map<string, string>();
    let writeError: unknown;
    const useBulk = missing.length > 8 || missing.some(track => isLocalTrackId(track.id));
    const remember = (requestedId: string, row: unknown) => {
      assertOwner();
      if (owner && rememberPlaylistWriteReceipt(owner, playlistId, row)) {
        acknowledged.set(requestedId, row.id);
      }
    };
    const bulk = async (chunk: Track[]) => {
      assertOwner();
      const result = await api.addPlaylistTrackSnapshots(playlistId, chunk);
      const wanted = new Set(chunk.map(track => track.id));
      for (const row of result?.items ?? []) {
        if (row?.track?.id && wanted.has(row.track.id)) remember(row.track.id, row);
      }
    };
    const individual = async (track: Track) => {
      assertOwner();
      try {
        if (isLocalTrackId(track.id)) await bulk([track]);
        else remember(track.id, await api.addPlaylistTrack(playlistId, track.id, track));
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
      }
    };
    const refresh = async () => {
      assertOwner();
      let response: PlaylistResponse;
      try {
        response = await api.getUserPlaylist(playlistId);
      } catch (error) {
        throw new PlaylistSelectionError("READ_AFTER", missing.length, undefined, error);
      }
      assertOwner();
      latestRaw = response;
      const latest = mergePlaylistWriteReceipts(owner, playlistId, response);
      const persisted = playlistTrackIds(latest);
      const rowIds = new Set(latest.items.map(item => item.id));
      return missing.filter(track => !persisted.has(track.id) && !rowIds.has(acknowledged.get(track.id) ?? ""));
    };
    try {
      try {
        if (useBulk) {
          for (let i = 0; i < missing.length; i += 100) {
            assertOwner();
            await bulk(missing.slice(i, i + 100));
          }
        } else {
          for (const track of missing) await individual(track);
        }
      } catch (error) {
        writeError = error;
      }
      let unsaved: Track[];
      try {
        unsaved = await refresh();
      } catch (error) {
        assertOwner();
        if (missing.every(track => acknowledged.has(track.id))) return missing.length;
        throw error;
      }
      const canRecover = writeError instanceof ApiError &&
        [400, 404, 405, 409, 413, 422].includes(writeError.status);
      if (unsaved.length && canRecover) {
        try {
          if (useBulk) {
            for (const track of unsaved) await individual(track);
          } else {
            assertOwner();
            await bulk(unsaved);
          }
        } catch (error) {
          writeError = error;
        }
        unsaved = await refresh();
      }
      if (unsaved.length) throw new PlaylistSelectionError(
        writeError === undefined ? "VERIFY_MISSING" : "WRITE",
        missing.length, missing.length - unsaved.length, writeError,
      );
      return missing.length;
    } finally {
      if (playlistLibraryOwner() === owner) {
        queryCache.delete(`playlist:detail:${playlistId}`);
        publishVerifiedPlaylist(mergePlaylistWriteReceipts(owner, playlistId, latestRaw), owner);
        notifyLibraryChanged();
      }
    }
  })());
}
