import { create } from "zustand";
import type { ImportReview } from "@/shared/api";
import type { Track as ApiTrackBase } from "@/shared/contracts";
import type { Track } from "@/shared/types";

export interface LibraryItemDetail {
  id: string;
  title: string;
  coverUrl: string;
  type: "album" | "artist" | "playlist";
  subtitle?: string;
  totalTracks?: number;
}

export interface PlaylistOption {
  id: string;
  title: string;
  description?: string;
  coverUrl: string;
  trackCount: number;
}

export interface TrackDetail {
  id: string;
  title: string;
  artists: string;
  coverUrl: string;
  duration?: string;
  durationMs?: number;
  trackSnapshot?: ApiTrackBase;
  playlists?: PlaylistOption[];
}

export interface RemoveLibraryDetail {
  id: string;
  title: string;
  coverUrl: string;
  type: "album" | "artist" | "playlist";
  subtitle?: string;
  isOwned?: boolean;
}

export interface RemovePlaylistDetail {
  trackId: string;
  playlistItemId?: string;
  trackTitle: string;
  trackArtists: string;
  trackCoverUrl: string;
  playlistId?: string;
  playlistTitle?: string;
}

interface ModalState {
  // Add to library
  addToLibraryOpen: boolean;
  addToLibraryItem: LibraryItemDetail | null;
  openAddToLibrary: (item: LibraryItemDetail) => void;
  closeAddToLibrary: () => void;

  // Add to playlist
  addToPlaylistOpen: boolean;
  addToPlaylistTrack: TrackDetail | null;
  addToPlaylistSelection: ApiTrackBase[];
  addToPlaylistSelectionDone: (() => void) | null;
  openAddToPlaylist: (track: TrackDetail) => void;
  openAddSelectionToPlaylist: (tracks: ApiTrackBase[], onDone?: () => void) => void;
  closeAddToPlaylist: () => void;

  downloadTrack: Track | null;
  openDownloadTrack: (track: Track) => void;
  closeDownloadTrack: () => void;

  // Create playlist
  createPlaylistOpen: boolean;
  createPlaylistInitialUrl: string;
  createPlaylistPendingTrack: TrackDetail | null;
  createPlaylistPendingSelection: ApiTrackBase[];
  createPlaylistSelectionDone: (() => void) | null;
  openCreatePlaylist: (initialUrl?: string, pendingTrack?: TrackDetail | null, selection?: ApiTrackBase[], onDone?: () => void) => void;
  closeCreatePlaylist: () => void;

  // Remove from library
  removeFromLibraryOpen: boolean;
  removeFromLibraryDetail: RemoveLibraryDetail | null;
  openRemoveFromLibrary: (detail: RemoveLibraryDetail) => void;
  closeRemoveFromLibrary: () => void;

  // Remove from playlist
  removeFromPlaylistOpen: boolean;
  removeFromPlaylistDetail: RemovePlaylistDetail | null;
  openRemoveFromPlaylist: (detail: RemovePlaylistDetail) => void;
  closeRemoveFromPlaylist: () => void;

  // Import SoundCloud likes
  importLikesOpen: boolean;
  importLikesInitialUsername: string;
  openImportLikes: (initialUsername?: string) => void;
  closeImportLikes: () => void;

  // Import Review / Decisions
  importReviewOpen: boolean;
  importReviewJobId: string | null;
  importReviewPrefetched: ImportReview[] | null;
  importReviewApprovedTracks: any[] | null;
  openImportReview: (jobId: string, prefetchedItems?: ImportReview[], approvedTracks?: any[]) => void;
  closeImportReview: () => void;

  // Search modal / panel
  searchOpen: boolean;
  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;

  // Settings modal
  settingsOpen: boolean;
  openSettings: () => void;
  closeSettings: () => void;
  toggleSettings: () => void;
}

export const useModalStore = create<ModalState>((set) => ({
  addToLibraryOpen: false,
  addToLibraryItem: null,
  openAddToLibrary: (item) =>
    set({ addToLibraryOpen: true, addToLibraryItem: item }),
  closeAddToLibrary: () =>
    set({ addToLibraryOpen: false, addToLibraryItem: null }),

  addToPlaylistOpen: false,
  addToPlaylistTrack: null,
  addToPlaylistSelection: [],
  addToPlaylistSelectionDone: null,
  openAddToPlaylist: (track) =>
    set({ addToPlaylistOpen: true, addToPlaylistTrack: track, addToPlaylistSelection: [], addToPlaylistSelectionDone: null }),
  openAddSelectionToPlaylist: (tracks, onDone) =>
    set({ addToPlaylistOpen: tracks.length > 0, addToPlaylistTrack: null, addToPlaylistSelection: tracks, addToPlaylistSelectionDone: onDone ?? null }),
  closeAddToPlaylist: () =>
    set({ addToPlaylistOpen: false, addToPlaylistTrack: null, addToPlaylistSelection: [], addToPlaylistSelectionDone: null }),

  downloadTrack: null,
  openDownloadTrack: (track) => set({ downloadTrack: track }),
  closeDownloadTrack: () => set({ downloadTrack: null }),

  createPlaylistOpen: false,
  createPlaylistInitialUrl: "",
  createPlaylistPendingTrack: null,
  createPlaylistPendingSelection: [],
  createPlaylistSelectionDone: null,
  openCreatePlaylist: (initialUrl = "", pendingTrack = null, selection = [], onDone) =>
    set({
      createPlaylistOpen: true,
      createPlaylistInitialUrl: initialUrl,
      createPlaylistPendingTrack: pendingTrack,
      createPlaylistPendingSelection: selection,
      createPlaylistSelectionDone: onDone ?? null,
    }),
  closeCreatePlaylist: () =>
    set({
      createPlaylistOpen: false,
      createPlaylistInitialUrl: "",
      createPlaylistPendingTrack: null,
      createPlaylistPendingSelection: [], createPlaylistSelectionDone: null,
    }),

  removeFromLibraryOpen: false,
  removeFromLibraryDetail: null,
  openRemoveFromLibrary: (detail) =>
    set({ removeFromLibraryOpen: true, removeFromLibraryDetail: detail }),
  closeRemoveFromLibrary: () =>
    set({ removeFromLibraryOpen: false, removeFromLibraryDetail: null }),

  removeFromPlaylistOpen: false,
  removeFromPlaylistDetail: null,
  openRemoveFromPlaylist: (detail) =>
    set({ removeFromPlaylistOpen: true, removeFromPlaylistDetail: detail }),
  closeRemoveFromPlaylist: () =>
    set({ removeFromPlaylistOpen: false, removeFromPlaylistDetail: null }),

  importLikesOpen: false,
  importLikesInitialUsername: "",
  openImportLikes: (initialUsername = "") =>
    set({ importLikesOpen: true, importLikesInitialUsername: initialUsername }),
  closeImportLikes: () =>
    set({ importLikesOpen: false, importLikesInitialUsername: "" }),

  importReviewOpen: false,
  importReviewJobId: null,
  importReviewPrefetched: null,
  importReviewApprovedTracks: null,
  openImportReview: (jobId, prefetchedItems, approvedTracks) =>
    set((state) => ({
      importReviewOpen: true,
      importReviewJobId: jobId,
      importReviewPrefetched: prefetchedItems?.length
        ? prefetchedItems
        : state.importReviewJobId === jobId
          ? state.importReviewPrefetched
          : null,
      importReviewApprovedTracks: approvedTracks?.length
        ? approvedTracks
        : state.importReviewJobId === jobId
          ? state.importReviewApprovedTracks
          : null,
    })),
  closeImportReview: () =>
    set({
      importReviewOpen: false,
    }),

  searchOpen: false,
  openSearch: () => set({ searchOpen: true }),
  closeSearch: () => set({ searchOpen: false }),
  toggleSearch: () => set((state) => ({ searchOpen: !state.searchOpen })),

  settingsOpen: false,
  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  toggleSettings: () => set((state) => ({ settingsOpen: !state.settingsOpen })),
}));
