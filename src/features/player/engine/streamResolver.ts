import { withDeadline } from "@/shared/utils/deadline";
import { diagnosticProvider, recordPlaybackDiagnostic } from "@/shared/media/playbackDiagnostics";
import { PlaybackRateLimitError } from "@/shared/media/playbackRateLimit";
import { getAuthSession } from "@/shared/api/auth-session";
import { resolveDirectAudioStream, toVideoId } from "@/shared/media/innertube";
import { prefersAccountPlayback, isYoutubeSignedIn, TV_ACCOUNT_PROFILE } from "@/shared/media/youtube";
import { resolveSoundCloudStream, toSoundCloudTrackId } from "@/shared/media/soundcloud";
import { resolveLinerStream } from "@/shared/media/liner/linerPlayback";
import { isAbortError } from "@/shared/utils/abort";
import { log } from "@/shared/utils/logger";
import { isNativeApp, nativePlatform } from "@/shared/platform/native";
import { diag } from "@/shared/platform/diag";
import {
  fromInnertubeStream,
  fromLinerStream,
  fromSoundCloudStream,
  type PlayableTrack,
  type PlaybackStream,
} from "./playbackStream";
import { findYoutubeStandIn } from "./youtubeStandIn";
import { findSoundCloudStandIns } from "./soundcloudStandIn";
import { getLocalTrack, isLocalTrackId } from "@/shared/media/local/localTracks";
import { audiusStreamUrl, isAudiusId } from "@/shared/media/audius";
import type { AudioQuality } from "../store/playerStore";

const DIRECT_SOURCE_BUDGET_MS = 20_000;
const ALTERNATE_SOURCE_BUDGET_MS = 12_000;

export type { BufferedPlaybackStream, PlayableTrack, PlaybackStream, UrlPlaybackStream } from "./playbackStream";

function audioOptions(quality: AudioQuality) {
  return {
    preferredCodec: nativePlatform() === "ios" || quality === "low" || quality === "standard" ? ("aac" as const) : ("opus" as const),
    preferHighest: nativePlatform() !== "ios" && (quality === "lossless" || quality === "320"),
  };
}

function isLossless(stream: PlaybackStream): boolean {
  return /^(?:flac|alac)$/i.test(stream.codec) ||
    /^(?:audio|application)\/(?:x-)?(?:flac|alac)\b/i.test(stream.mimeType);
}

async function resolveYoutubeStandIn(track: PlayableTrack, signal?: AbortSignal, quality: AudioQuality = "high", avoidInvidious = false): Promise<PlaybackStream> {
  const videoId = await findYoutubeStandIn(track, signal);
  if (!videoId) {
    recordPlaybackDiagnostic("youtube", "resolve", "unavailable");
    throw new Error("No matching YouTube track found");
  }
  log("cyan", "playback", `playing youtube stand-in ${videoId} for "${track.title}"`);
  return fromInnertubeStream(await resolveDirectAudioStream(videoId, { signal, ...audioOptions(quality), allowInvidious: !avoidInvidious }));
}

async function resolveSoundCloud(track: PlayableTrack, signal?: AbortSignal, quality: AudioQuality = "high", avoidInvidious = false): Promise<PlaybackStream> {
  try {
    const stream = fromSoundCloudStream(await withDeadline(DIRECT_SOURCE_BUDGET_MS, signal, attempt => resolveSoundCloudStream(track.id, { signal: attempt })));
    recordPlaybackDiagnostic("soundcloud", "resolve", "ok");
    return stream;
  } catch (soundCloudError) {
    if (!isAbortError(soundCloudError, signal)) recordPlaybackDiagnostic("soundcloud", "resolve", "failed", soundCloudError);
    if (soundCloudError instanceof PlaybackRateLimitError || isAbortError(soundCloudError, signal)) throw soundCloudError;
    log("yellow", "playback", `soundcloud resolution failed, searching youtube: ${String(soundCloudError)}`);
    try {
      const stream = await withDeadline(ALTERNATE_SOURCE_BUDGET_MS, signal, attempt => resolveYoutubeStandIn(track, attempt, quality, avoidInvidious));
      recordPlaybackDiagnostic(diagnosticProvider(stream.source), "resolve", "ok");
      return stream;
    } catch (standInError) {
      if (isAbortError(standInError, signal)) throw standInError;
      recordPlaybackDiagnostic("youtube", "resolve", "failed", standInError);
      throw soundCloudError;
    }
  }
}

/** YouTube failed (region lock, blocked network): try the same song on SoundCloud */
async function withSoundCloudFallback(
  track: PlayableTrack,
  primary: (signal: AbortSignal) => Promise<PlaybackStream>,
  signal?: AbortSignal,
): Promise<PlaybackStream> {
  try {
    const stream = await withDeadline(DIRECT_SOURCE_BUDGET_MS, signal, primary);
    recordPlaybackDiagnostic(diagnosticProvider(stream.source), "resolve", "ok");
    return stream;
  } catch (youtubeError) {
    if (!isAbortError(youtubeError, signal)) recordPlaybackDiagnostic("youtube", "resolve", "failed", youtubeError);
    if (youtubeError instanceof PlaybackRateLimitError || isAbortError(youtubeError, signal)) throw youtubeError;
    try {
      const alternate = await withDeadline(ALTERNATE_SOURCE_BUDGET_MS, signal, async attempt => {
        const scIds = await findSoundCloudStandIns(track, attempt);
        for (const scId of scIds) {
          attempt.throwIfAborted();
          try {
            const stream = fromSoundCloudStream(await resolveSoundCloudStream(scId, { signal: attempt }));
            attempt.throwIfAborted();
            log("cyan", "playback", `youtube failed, playing soundcloud stand-in ${scId} for "${track.title}"`);
            recordPlaybackDiagnostic("soundcloud", "resolve", "ok");
            return stream;
          } catch (error) {
            if (isAbortError(error, attempt) || error instanceof PlaybackRateLimitError) throw error;
            recordPlaybackDiagnostic("soundcloud", "resolve", "failed", error);
            log("yellow", "playback", `soundcloud candidate failed: ${String(error)}`);
          }
        }
        if (!scIds.length) recordPlaybackDiagnostic("soundcloud", "resolve", "unavailable");
        return null;
      });
      if (alternate) return alternate;
    } catch (scError) {
      if (isAbortError(scError, signal)) throw scError;
      recordPlaybackDiagnostic("soundcloud", "resolve", "failed", scError);
      log("yellow", "playback", `soundcloud fallback failed: ${String(scError)}`);
    }
    throw youtubeError;
  }
}

async function resolveYoutubeTrack(track: PlayableTrack, videoId: string, signal?: AbortSignal, quality: AudioQuality = "high", preferDirect = false, avoidInvidious = false): Promise<PlaybackStream> {
  signal?.throwIfAborted();
  const serverController = new AbortController();
  const directController = new AbortController();
  const serverSignal = signal ? AbortSignal.any([signal, serverController.signal]) : serverController.signal;
  const directSignal = signal ? AbortSignal.any([signal, directController.signal]) : directController.signal;
  const startedAt = performance.now();
  let directError: unknown;
  // Neither a slow catalog probe nor a missing server copy should delay YouTube.
  const server = resolveLinerStream(videoId, serverSignal).then(liner => {
    if (!liner) {
      if (isNativeApp()) diag(`stream source: server miss in ${Math.round(performance.now() - startedAt)}ms`);
      throw new Error("No server audio");
    }
    if (isNativeApp()) diag(`stream source: server hit in ${Math.round(performance.now() - startedAt)}ms`);
    return fromLinerStream(liner, track);
  });
  const directStartedAt = startedAt;
  const direct = withSoundCloudFallback(track, async attempt => {
    if (isYoutubeSignedIn() && prefersAccountPlayback()) {
      try {
        return fromInnertubeStream(await resolveDirectAudioStream(videoId, { signal: attempt, profiles: [TV_ACCOUNT_PROFILE], ...audioOptions(quality), allowInvidious: false }));
      } catch (error) {
        if (error instanceof PlaybackRateLimitError || isAbortError(error, attempt)) throw error;
        log("yellow", "playback", `YouTube account playback failed, using public playback: ${String(error)}`);
      }
    }
    return fromInnertubeStream(await resolveDirectAudioStream(videoId, { signal: attempt, ...audioOptions(quality), allowInvidious: !avoidInvidious }));
  }, directSignal).then(stream => {
    if (isNativeApp()) diag(`stream source: direct resolved in ${Math.round(performance.now() - directStartedAt)}ms`);
    return stream;
  }).catch(error => {
    directError = error;
    if (isNativeApp() && !isAbortError(error, directSignal)) diag(`stream source: direct failed after ${Math.round(performance.now() - directStartedAt)}ms (${String(error).slice(0, 100)})`);
    throw error;
  });
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A server URL that failed in the player must not win the same race on recovery.
    // Keep the new server URL as a last resort if the direct source is unavailable.
    let stream = preferDirect
      ? await Promise.any([
          direct,
          // If the alternate provider stalls, don't wait forever when the
          // server has already returned a refreshed URL.
          Promise.race([direct.catch(() => undefined), new Promise<void>(resolve => {
            recoveryTimer = setTimeout(resolve, 12_000);
          })]).then(() => server),
        ])
      : await Promise.any([server, direct]);
    if (!preferDirect && quality === "lossless" && !isLossless(stream)) {
      const original = await server.catch(() => null);
      if (original && isLossless(original)) stream = original;
    } else if (!preferDirect && quality === "320" && (isLossless(stream) || stream.bitrate !== 320_000)) {
      const candidates = await Promise.all([server.catch(() => null), direct.catch(() => null)]);
      for (const candidate of candidates) {
        if (candidate && !isLossless(candidate) && (
          isLossless(stream) ||
          Math.abs(candidate.bitrate - 320_000) < Math.abs(stream.bitrate - 320_000)
        )) stream = candidate;
      }
    }
    signal?.throwIfAborted();
    return stream;
  } catch (error) {
    signal?.throwIfAborted();
    throw directError ?? error;
  } finally {
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
    serverController.abort();
    directController.abort();
  }
}

async function resolveStream(track: PlayableTrack, signal?: AbortSignal, quality: AudioQuality = "high", preferDirect = false, avoidInvidious = false): Promise<PlaybackStream> {
  if (isLocalTrackId(track.id)) {
    // the user's own file: play the stored Blob, never look for a stand-in
    const record = await getLocalTrack(track.id);
    if (!record) throw new Error("This uploaded track is no longer on this device");
    return { blob: record.blob, mimeType: record.mimeType, codec: "", bitrate: 0, expiresAtMs: null, contentLength: record.size };
  }
  if (toSoundCloudTrackId(track.id)) return resolveSoundCloud(track, signal, quality, avoidInvidious);
  if (isAudiusId(track.id)) {
    // the API answers with a redirect to the artist's mp3 on a content node
    log("cyan", "playback", `playing "${track.title}" from Audius`);
    return { url: audiusStreamUrl(track.id), mimeType: "audio/mpeg", codec: "mp3", bitrate: 320_000, expiresAtMs: null };
  }
  const videoId = toVideoId(track.id);
  if (videoId) return resolveYoutubeTrack(track, videoId, signal, quality, preferDirect, avoidInvidious);
  return withSoundCloudFallback(track, attempt => resolveYoutubeStandIn(track, attempt, quality, avoidInvidious), signal);
}


// A manual Next and look-ahead can ask for the same stream at the same time.
// A caller may stop waiting without cancelling the lookup for the other one.
type StreamRequest = { promise: Promise<PlaybackStream>; controller: AbortController; subscribers: number };
const resolvingStreams = new Map<string, StreamRequest>();

export async function resolvePlaybackStream(
  track: PlayableTrack,
  signal?: AbortSignal,
  quality: AudioQuality = "high",
  preferDirect = false,
  avoidInvidious = false,
): Promise<PlaybackStream> {
  signal?.throwIfAborted();
  const session = getAuthSession();
  const key = JSON.stringify([
    track.id, quality, preferDirect, avoidInvidious, session?.authBackend, session?.user?.id,
    isYoutubeSignedIn(), prefersAccountPlayback(),
  ]);
  let request = resolvingStreams.get(key);
  if (!request) {
    const controller = new AbortController();
    const shared: StreamRequest = { controller, subscribers: 0, promise: resolveStream(track, controller.signal, quality, preferDirect, avoidInvidious) };
    shared.promise = shared.promise.finally(() => {
      if (resolvingStreams.get(key) === shared) resolvingStreams.delete(key);
    });
    request = shared;
    resolvingStreams.set(key, request);
  }
  request.subscribers++;
  let onAbort: (() => void) | undefined;
  try {
    if (!signal) return await request.promise;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    return await Promise.race([request.promise, cancelled]);
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    if (--request.subscribers === 0 && resolvingStreams.get(key) === request) {
      resolvingStreams.delete(key);
      request.controller.abort();
    }
  }
}
