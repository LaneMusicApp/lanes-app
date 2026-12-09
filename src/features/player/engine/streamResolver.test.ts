import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePlaybackStream } from "./streamResolver";

const mocks = vi.hoisted(() => ({ liner: vi.fn(), youtube: vi.fn(), soundcloud: vi.fn() }));
vi.mock("@/shared/api/auth-session", () => ({ getAuthSession: () => null }));
vi.mock("@/shared/media/innertube", () => ({ resolveDirectAudioStream: mocks.youtube, toVideoId: (id: string) => id }));
vi.mock("@/shared/media/youtube", () => ({ prefersAccountPlayback: () => false, isYoutubeSignedIn: () => false, PLAYBACK_PROFILES: [] }));
vi.mock("@/shared/media/soundcloud", () => ({ resolveSoundCloudStream: mocks.soundcloud, toSoundCloudTrackId: () => null }));
vi.mock("@/shared/media/liner/linerPlayback", () => ({ resolveLinerStream: mocks.liner }));
vi.mock("@/shared/platform/native", () => ({ isNativeApp: () => false, nativePlatform: () => null }));
vi.mock("@/shared/platform/diag", () => ({ diag: () => {} }));
vi.mock("@/shared/media/local/localTracks", () => ({ getLocalTrack: vi.fn(), isLocalTrackId: () => false }));
vi.mock("@/shared/media/audius", () => ({ isAudiusId: () => false, audiusStreamUrl: vi.fn() }));
vi.mock("./soundcloudStandIn", () => ({ findSoundCloudStandIn: async () => null }));
vi.mock("./youtubeStandIn", () => ({ findYoutubeStandIn: vi.fn() }));

const track = { id: "abcdefghijk", title: "Test", artists: "Artist", durationMs: 180_000 };
const liner = { url: "https://server.example/audio", mimeType: "audio/ogg", size: 1000, expiresAt: "2099-01-01" };
const youtube = { url: "https://youtube.example/audio", mimeType: "audio/mp4", codec: "aac", bitrate: 128000, expiresAt: "2099-01-01" };

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe("playback recovery", () => {
  it("retains fast server playback normally but chooses direct on server recovery", async () => {
    mocks.liner.mockResolvedValue(liner);
    mocks.youtube.mockImplementation(async () => { await new Promise(resolve => setTimeout(resolve, 10)); return youtube; });
    expect((await resolvePlaybackStream(track)).source).toBe("liner");
    expect((await resolvePlaybackStream(track, undefined, "high", true)).source).toBe("youtube");
  });

  it("can still use the server when direct recovery fails", async () => {
    mocks.liner.mockResolvedValue(liner);
    mocks.youtube.mockRejectedValue(new Error("unreachable"));
    expect((await resolvePlaybackStream(track, undefined, "high", true)).source).toBe("liner");
  });

  it("uses a refreshed server URL after the alternate provider stalls", async () => {
    vi.useFakeTimers();
    mocks.liner.mockResolvedValue(liner);
    mocks.youtube.mockImplementation((_id, { signal }) => new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const request = resolvePlaybackStream(track, undefined, "high", true);
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await request).source).toBe("liner");
  });

  it("only aborts shared source resolution when the last subscriber leaves", async () => {
    const signals: AbortSignal[] = [];
    const wait = (signal: AbortSignal) => new Promise<never>((_, reject) => {
      signals.push(signal);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    mocks.liner.mockImplementation((_id, signal) => wait(signal));
    mocks.youtube.mockImplementation((_id, { signal }) => wait(signal));
    const first = new AbortController();
    const second = new AbortController();
    const a = resolvePlaybackStream(track, first.signal);
    const b = resolvePlaybackStream(track, second.signal);
    const aError = expect(a).rejects.toMatchObject({ name: "AbortError" });
    const bError = expect(b).rejects.toMatchObject({ name: "AbortError" });
    first.abort();
    await aError;
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => !signal.aborted)).toBe(true);
    second.abort();
    await bError;
    expect(signals.every(signal => signal.aborted)).toBe(true);
    mocks.liner.mockResolvedValue(liner);
    expect((await resolvePlaybackStream(track)).source).toBe("liner");
  });
});
