import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveInvidiousAudioStream } from "./invidiousFallback";
vi.mock("@/shared/platform/native", () => ({ isNativeApp: () => false }));
vi.mock("@/shared/platform/browser", () => ({ isBrowserRuntime: () => false }));
const metadata = () => new Response(JSON.stringify({ adaptiveFormats: [{ itag: 251, type: 'audio/webm; codecs="opus"', bitrate: 128000 }] }), { status: 200 });
afterEach(() => vi.unstubAllGlobals());
describe("Invidious audio validation", () => {
  it("rejects an error document even if the metadata lookup succeeded", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response("<html>unavailable</html>", { status: 200, headers: { "content-type": "text/html" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(resolveInvidiousAudioStream("abcdefghijk")).rejects.toThrow("non-audio response");
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("latest_version"), expect.objectContaining({ credentials: "omit", headers: { Range: "bytes=0-63" } }));
  });
  it("rejects an audio error HTTP status before the player sees the URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response(null, { status: 500 })));
    await expect(resolveInvidiousAudioStream("abcdefghijk")).rejects.toThrow("HTTP 500");
  });
  it("returns valid range audio and identifies the provider", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), { status: 206, headers: { "content-type": "audio/webm" } })));
    expect(await resolveInvidiousAudioStream("abcdefghijk")).toMatchObject({ provider: "invidious", codec: "opus", itag: 251 });
  });
  it("rejects HTML wrongly labeled as a binary file", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response("<html>oops", { status: 200, headers: { "content-type": "application/octet-stream" } })));
    await expect(resolveInvidiousAudioStream("abcdefghijk")).rejects.toThrow("non-audio response");
  });
});
