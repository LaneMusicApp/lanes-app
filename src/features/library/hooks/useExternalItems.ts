import { youtubePlaylistArtwork } from "@/shared/media/youtube/account/playlistArtwork";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api, mediaUrl, toMaxQualityAvatarUrl } from "@/shared/api";
import type { LibraryItemViewModel } from "../types";
import { getPlaylistCover } from "../services/playlistCovers";
import { readCoverMarker } from "../services/playlistCoverMarker";
import { asRecord, stringValue } from "@/shared/utils/json";
import {
  confirmPlaylistRemovals, isPlaylistRemoved, playlistLibraryOwner, playlistRemovalGeneration,
  playlistRemovalSnapshot, subscribePlaylistRemovals,
} from "../services/playlistRemovals";

export type EntityType = "album" | "artist" | "playlist";

type SavedArtistChange = { id: string; snapshot: Record<string, unknown> | null };
const savedArtistChanged = "library:saved-artist-changed";

export function notifySavedArtistChanged(change: SavedArtistChange) {
  window.dispatchEvent(new CustomEvent(savedArtistChanged, { detail: change }));
}

function artistLibraryItem(id: string, snapshot: Record<string, unknown>, addedAt: string): LibraryItemViewModel {
  const cover = stringValue(asRecord(snapshot.cover)?.url);
  return {
    id,
    title: stringValue(snapshot.name) || stringValue(snapshot.title) || id,
    subtitle: "Artist",
    imageUrl: cover ? toMaxQualityAvatarUrl(mediaUrl(cover)) : "",
    kind: "artist",
    href: `/artist?id=${encodeURIComponent(id)}`,
    addedAt,
    isOwned: false,
  };
}

export function useExternalItems(type: EntityType) {
  const [data, setData] = useState<LibraryItemViewModel[]>([]);
  const removalRevision = useSyncExternalStore(subscribePlaylistRemovals, playlistRemovalSnapshot, playlistRemovalSnapshot);
  const visibleData = useMemo(() => type === "playlist" ? data.filter(item => !isPlaylistRemoved(item.id)) : data, [data, type, removalRevision]);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    const load = async () => {
      const current = ++sequence;
      const owner = playlistLibraryOwner();
      const generation = playlistRemovalGeneration();
      try {
        const collectionType =
          type === "album" ? "albums" : type === "artist" ? "artists" : "playlists";
        const response = await api.listSavedCollections(collectionType);
        if (!active || current !== sequence || owner !== playlistLibraryOwner()) return;
        const items = await Promise.all(response.items.map(async (entry: any) => {
          const value = entry[type];
          if (type === "artist") return artistLibraryItem(value.id, value, entry.savedAt);
          const rawCover = value.cover ? mediaUrl(value.cover.url) : "";
          let cover = rawCover;
          if (!cover && type === "playlist") {
            cover = getPlaylistCover(value.id) || "";
            if (!cover) {
              try {
                const detail = await api.getUserPlaylist(value.id);
                cover = readCoverMarker(detail.playlist.description) || "";
              } catch {
                // Saved catalog playlists may not belong to the current user.
              }
            }
          }
          return {
            id: value.id,
            title: value.title,
            subtitle:
              type === "playlist"
                  ? (value.author || (value.trackCount ? `${value.trackCount} tracks` : "Playlist"))
                  : [value.year, value.trackCount ? `${value.trackCount} tracks` : undefined].filter(Boolean).join(" • "),
            imageUrl: type === "playlist" ? youtubePlaylistArtwork(value.id, cover) : cover,
            kind: type,
            href:
              type === "playlist"
                  ? `/collection?type=playlist&id=${encodeURIComponent(value.id)}`
                  : `/collection?type=album&id=${encodeURIComponent(value.id)}`,
            addedAt: entry.savedAt,
            trackCount: value.trackCount,
            isOwned: false,
          };
        }));
        if (!active || current !== sequence || owner !== playlistLibraryOwner() || generation !== playlistRemovalGeneration()) return;
        setData(items);
        if (type === "playlist") confirmPlaylistRemovals("saved", new Set(items.map(item => item.id)), generation, owner);
      } catch { /* Retain the last confirmed items if a refresh fails. */ }
    };
    void load();
    const refresh = () => void load();
    const resetAccount = () => {
      setData([]);
      refresh();
    };
    const applyArtistChange = (event: Event) => {
      const { id, snapshot } = (event as CustomEvent<SavedArtistChange>).detail;
      sequence++;
      const added = snapshot && artistLibraryItem(id, snapshot, new Date().toISOString());
      setData(previous => {
        const remaining = previous.filter(artist => artist.id !== id);
        return added ? [added, ...remaining] : remaining;
      });
    };
    window.addEventListener("library:changed", refresh);
    window.addEventListener("auth:changed", resetAccount);
    if (type === "artist") window.addEventListener(savedArtistChanged, applyArtistChange);
    return () => {
      active = false;
      window.removeEventListener("library:changed", refresh);
      window.removeEventListener("auth:changed", resetAccount);
      window.removeEventListener(savedArtistChanged, applyArtistChange);
    };
  }, [type]);
  return { data: visibleData };
}
