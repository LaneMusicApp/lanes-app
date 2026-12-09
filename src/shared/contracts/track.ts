import type { Cover } from './cover';

export interface TrackArtist {
  id: string;
  name: string;
}

export interface TrackAlbum {
  id: string;
  title: string;
}

export interface Track {
  id: string;
  title: string;
  artists: TrackArtist[];
  album?: TrackAlbum;
  durationMs: number;
  releaseDate?: string;
  plays?: number;
  cover?: Cover;
  explicit?: boolean;
  musicVideoType?: string;
  /** Album metadata is known, but no matching audio recording is available. */
  catalogUnavailable?: boolean;
}

export interface ApiTrack extends Track {
  type?: 'track';
  viewer?: {
    liked: boolean;
  };
}

export interface TrackDetails extends Track {
  description?: string;
  releaseDate?: string;
  viewer?: {
    liked: boolean;
  };
  relatedTracks?: Track[];
}

export type ApiTrackDetails = TrackDetails;
