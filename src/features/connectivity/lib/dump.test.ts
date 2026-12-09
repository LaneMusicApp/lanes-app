import { describe, expect, it } from "vitest";
import { buildOfflineDump, dumpFilename } from "./dump";
import { recordPlaybackDiagnostic, getPlaybackDiagnostics } from "@/shared/media/playbackDiagnostics";

const input = { checks: [], failures: [], main: null, endpoints: { api: "https://lane.example", covers: "https://covers.example", link: "https://links.example" } };
describe("Lane support report", () => {
  it("exports recent playback failures under the Lane filename without raw errors or private URLs", () => {
    recordPlaybackDiagnostic("youtube", "resolve", "failed", new Error("HTTP 403 https://example.com/audio?token=SECRET"));
    const dump = buildOfflineDump(input);
    expect(dumpFilename(dump)).toMatch(/^lane-offline-dump-.*\.json$/);
    expect(dump.playback.at(-1)).toMatchObject({ provider: "youtube", stage: "resolve", outcome: "failed", reason: "forbidden", httpStatus: 403 });
    expect(JSON.stringify(dump)).not.toContain("SECRET");
    expect(JSON.stringify(dump)).not.toContain("https://example.com/audio");
  });

  it("records media errors, successful playback and bounds the session history", () => {
    for (let i = 0; i < 50; i++) recordPlaybackDiagnostic("lane", "resolve", "unavailable", undefined, undefined, 404);
    recordPlaybackDiagnostic("lane", "media", "failed", "decoder failed", 3);
    recordPlaybackDiagnostic("soundcloud", "start", "ok");
    const events = getPlaybackDiagnostics();
    expect(events).toHaveLength(40);
    expect(events.at(-2)).toMatchObject({ provider: "lane", stage: "media", mediaCode: 3, reason: "decode" });
    expect(events.at(-1)).toMatchObject({ provider: "soundcloud", stage: "start", outcome: "ok" });
    events[0].provider = "other";
    expect(getPlaybackDiagnostics()[0].provider).toBe("lane");
  });
});
