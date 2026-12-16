import type { Track } from './track';

export type PlaybackContextType =
  | 'album'
  | 'playlist'
  | 'radio'
  | 'search'
  | 'library'
  | 'explore'
  | 'direct';

export interface PlaybackContext {
  type: PlaybackContextType | string;
  id?: string;
}

export interface RecordPlaybackEventRequest {
  playbackSessionId: string;
  /** Original UTC playback time, including events delivered after offline use. */
  listenedAt?: string;
  listeningSessionId: string;
  trackId: string;
  trackSnapshot?: Track;
  playedDurationMs: number;
  trackDurationMs?: number;
  completionRate: number;
  completed?: boolean;
  skipped?: boolean;
  loopCount?: number;
  hasSeekBackward?: boolean;
  context?: PlaybackContext;
}

export interface PlaybackHistoryItem {
  id: string;
  playbackSessionId: string;
  listeningSessionId: string;
  track: Track;
  playedDurationMs: number;
  completionRate: number;
  completed: boolean;
  skipped: boolean;
  loopCount: number;
  hasSeekBackward: boolean;
  context?: PlaybackContext;
  listenedAt: string;
}

export interface PlaybackHistoryResponse {
  items: PlaybackHistoryItem[];
  nextCursor: string | null;
}

export type PopularTimeWindow = '24h' | '7d' | '30d' | 'all';

export interface PopularTrackItem {
  rank: number;
  track: Track;
  playCount: number;
  /** Sum of actual playback time within this chart's window. */
  playedDurationMs?: number;
  uniqueListeners: number;
  score: number;
  viewer?: {
    liked: boolean;
  };
}

export interface PopularTracksResponse {
  window: PopularTimeWindow;
  generatedAt: string;
  items: PopularTrackItem[];
}

/** Owner-only summary for the UTC period January 1 through December 10. */
export interface WrappedSummary {
  year: number;
  start: string;
  endExclusive: string;
  totalPlayedMs: number;
  qualifiedPlays: number;
  uniqueTracks: number;
  uniqueArtists: number;
  /** 2 = deduplicated per normalized artist name and playback session. */
  artistIdentityVersion?: number;
  uniqueAlbums: number;
  skips: number;
  loops: number;
  listeningSessions: number;
  activeDays: number;
  longestDay: { day: string; ms: number } | null;
  topTracks: Array<{ track_id: string; track: Partial<Track>; plays: number; ms: number }>;
  topArtists: Array<{ artist_key: string; name: string; plays: number; ms: number }>;
  topAlbums: Array<{ album_id: string; title: string | null; plays: number; ms: number }>;
  byMonth: Array<{ month: string; ms: number }>;
  byHour: Array<{ hour: number; ms: number }>;
  byContext: Array<{ type: string; plays: number; ms: number }>;
}
