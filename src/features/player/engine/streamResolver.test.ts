import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePlaybackStream } from "./streamResolver";

const mocks = vi.hoisted(() => ({ liner: vi.fn(), youtube: vi.fn(), soundcloud: vi.fn(), standIns: vi.fn(), signedIn: vi.fn() }));
vi.mock("@/shared/api/auth-session", () => ({ getAuthSession: () => null }));
vi.mock("@/shared/media/innertube", () => ({ resolveDirectAudioStream: mocks.youtube, toVideoId: (id: string) => id }));
vi.mock("@/shared/media/youtube", () => ({ prefersAccountPlayback: mocks.signedIn, isYoutubeSignedIn: mocks.signedIn, TV_ACCOUNT_PROFILE: { clientName: "TVHTML5", acceptsOAuth: true }, PLAYBACK_PROFILES: [] }));
vi.mock("@/shared/media/soundcloud", () => ({ resolveSoundCloudStream: mocks.soundcloud, toSoundCloudTrackId: () => null }));
vi.mock("@/shared/media/liner/linerPlayback", () => ({ resolveLinerStream: mocks.liner }));
vi.mock("@/shared/platform/native", () => ({ isNativeApp: () => false, nativePlatform: () => null }));
vi.mock("@/shared/platform/diag", () => ({ diag: () => {} }));
vi.mock("@/shared/media/local/localTracks", () => ({ getLocalTrack: vi.fn(), isLocalTrackId: () => false }));
vi.mock("@/shared/media/audius", () => ({ isAudiusId: () => false, audiusStreamUrl: vi.fn() }));
vi.mock("./soundcloudStandIn", () => ({ findSoundCloudStandIns: mocks.standIns }));
vi.mock("./youtubeStandIn", () => ({ findYoutubeStandIn: vi.fn() }));

const track = { id: "abcdefghijk", title: "Test", artists: "Artist", durationMs: 180_000 };
const liner = { url: "https://server.example/audio", mimeType: "audio/ogg", size: 1000, expiresAt: "2099-01-01" };
const youtube = { url: "https://youtube.example/audio", mimeType: "audio/mp4", codec: "aac", bitrate: 128000, expiresAt: "2099-01-01" };

beforeEach(() => { vi.resetAllMocks(); mocks.standIns.mockResolvedValue([]); mocks.signedIn.mockReturnValue(false); });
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

  it("tries another compatible SoundCloud candidate if the first is unplayable", async () => {
    mocks.liner.mockResolvedValue(null);
    mocks.youtube.mockRejectedValue(new Error("unreachable"));
    mocks.standIns.mockResolvedValue(["sc:1", "sc:2"]);
    mocks.soundcloud.mockRejectedValueOnce(new Error("no_playable_transcoding"))
      .mockResolvedValueOnce({ url: "https://sc.example/audio", mimeType: "audio/mpeg", codec: "mp3", bitrate: 128000 });
    expect((await resolvePlaybackStream(track)).source).toBe("soundcloud");
    expect(mocks.soundcloud.mock.calls.map(args => args[0])).toEqual(["sc:1", "sc:2"]);
  });

  it("tries SoundCloud after a non-cooperative YouTube provider stalls", async () => {
    vi.useFakeTimers();
    mocks.liner.mockResolvedValue(null);
    mocks.youtube.mockImplementation(() => new Promise(() => {}));
    mocks.standIns.mockResolvedValue(["sc:1"]);
    mocks.soundcloud.mockResolvedValue({ url: "https://sc.example/audio", mimeType: "audio/mpeg", codec: "mp3", bitrate: 128000 });
    const request = resolvePlaybackStream(track);
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await request).source).toBe("soundcloud");
    expect(mocks.youtube.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("bounds both stalled providers and does not let a late search start another lookup", async () => {
    vi.useFakeTimers();
    mocks.liner.mockResolvedValue(null);
    mocks.youtube.mockImplementation(() => new Promise(() => {}));
    let finishSearch!: (ids: string[]) => void;
    mocks.standIns.mockImplementation(() => new Promise(resolve => { finishSearch = resolve; }));
    const request = resolvePlaybackStream(track);
    const rejected = expect(request).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(32_000);
    await rejected;
    finishSearch(["sc:1"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.soundcloud).not.toHaveBeenCalled();
  });

  it("does not immediately reuse the Invidious provider after a media failure", async () => {
    mocks.liner.mockResolvedValue(null);
    mocks.youtube.mockResolvedValue({ ...youtube, provider: "invidious" });
    expect((await resolvePlaybackStream(track)).source).toBe("invidious");
    mocks.youtube.mockResolvedValue(youtube);
    await resolvePlaybackStream(track, undefined, "high", false, true);
    expect(mocks.youtube).toHaveBeenLastCalledWith(track.id, expect.objectContaining({ allowInvidious: false }));
  });

  it("does not run every public profile twice when account playback fails", async () => {
    mocks.signedIn.mockReturnValue(true);
    mocks.liner.mockResolvedValue(null);
    mocks.youtube.mockRejectedValueOnce(new Error("account playback unavailable")).mockResolvedValueOnce(youtube);
    expect((await resolvePlaybackStream(track)).source).toBe("youtube");
    expect(mocks.youtube).toHaveBeenCalledTimes(2);
    expect(mocks.youtube.mock.calls[0][1]).toMatchObject({ profiles: [{ clientName: "TVHTML5", acceptsOAuth: true }], allowInvidious: false });
    expect(mocks.youtube.mock.calls[1][1]).not.toHaveProperty("profiles");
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
