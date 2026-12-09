import type { ResolvedAudioStream } from "@/shared/media/innertube";
import type { ResolvedSoundCloudStream } from "@/shared/media/soundcloud";
import type { LinerAudioStream } from "@/shared/media/liner/linerPlayback";
import type { Track } from "@/shared/types";

interface PlaybackStreamFormat {
  source?: "liner" | "youtube" | "soundcloud" | "invidious";
  mimeType: string;
  codec: string;
  bitrate: number;
  contentLength?: number;
}

export interface UrlPlaybackStream extends PlaybackStreamFormat {
  hls?: boolean;
  url: string;
  expiresAtMs: number | null;
  blob?: undefined;
}

export interface BufferedPlaybackStream extends PlaybackStreamFormat {
  blob: Blob;
  expiresAtMs: null;
  url?: undefined;
}

export type PlaybackStream = UrlPlaybackStream | BufferedPlaybackStream;

export type PlayableTrack = Pick<Track, "id" | "title" | "artists" | "durationMs">;

function toTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function fromInnertubeStream(direct: ResolvedAudioStream): PlaybackStream {
  return {
    source: direct.provider ?? "youtube",
    url: direct.url,
    mimeType: direct.mimeType,
    codec: direct.codec,
    bitrate: direct.bitrate,
    expiresAtMs: toTimestamp(direct.expiresAt),
    ...(direct.contentLength ? { contentLength: direct.contentLength } : {}),
  };
}

export function fromSoundCloudStream(stream: ResolvedSoundCloudStream): PlaybackStream {
  const format = { source: "soundcloud" as const, mimeType: stream.mimeType, codec: stream.codec, bitrate: stream.bitrate };
  if (stream.blob) {
    return { ...format, blob: stream.blob, expiresAtMs: null, contentLength: stream.contentLength };
  }
  return {
    ...format,
    url: stream.url,
    ...(stream.hls ? { hls: true } : {}),
    expiresAtMs: toTimestamp(stream.expiresAt),
    ...(stream.contentLength ? { contentLength: stream.contentLength } : {}),
  };
}

export function fromLinerStream(stream: LinerAudioStream, track: PlayableTrack): PlaybackStream {
  const seconds = track.durationMs ? track.durationMs / 1000 : 0;
  return {
    source: "liner",
    url: stream.url,
    mimeType: stream.mimeType,
    codec: stream.codec ?? (/^(?:audio|application)\/(?:x-)?flac\b/i.test(stream.mimeType) ? "flac" : "opus"),
    bitrate: seconds > 0 ? Math.round((stream.size * 8) / seconds) : 0,
    expiresAtMs: toTimestamp(stream.expiresAt),
    ...(stream.size ? { contentLength: stream.size } : {}),
  };
}
