import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaybackOutbox } from "./playbackOutbox";
import type { RecordPlaybackEventRequest } from "../contracts/history";

const event = (id: string, duration = 30_000): RecordPlaybackEventRequest => ({
  playbackSessionId: id,
  listeningSessionId: "listening-1",
  trackId: "track",
  listenedAt: "2027-01-01T10:00:00.000Z",
  playedDurationMs: duration,
  completionRate: duration / 100_000,
});

describe("PlaybackOutbox", () => {
  let owner: string | null;
  let online: boolean;
  let send: ReturnType<typeof vi.fn<(event: RecordPlaybackEventRequest, owner: string) => Promise<void>>>;
  const make = () => new PlaybackOutbox({
    owner: () => owner, online: () => online, storage: localStorage, send, onError: () => {},
  });
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    owner = "hyprr:alice";
    online = true;
    send = vi.fn(async () => {});
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the original timestamp and survives restart while offline", async () => {
    online = false;
    await make().enqueue(owner!, event("a"));
    expect(send).not.toHaveBeenCalled();
    online = true;
    await make().flush();
    expect(send).toHaveBeenCalledWith(event("a"), owner);
    expect(localStorage.length).toBe(0);
  });

  it("coalesces checkpoints and final snapshot", async () => {
    const box = make();
    online = false;
    await box.enqueue(owner!, event("a"));
    const final = { ...event("a", 70_000), completed: true };
    await box.enqueue(owner!, final);
    expect(localStorage.length).toBe(1);
    online = true;
    await box.flush();
    expect(send.mock.calls).toEqual([[final, owner]]);
  });

  it("does not delete a final update queued during a checkpoint request", async () => {
    const box = make();
    let resolve!: () => void;
    send.mockImplementationOnce(() => new Promise<void>(r => { resolve = r; }));
    const first = box.enqueue(owner!, event("a"));
    await Promise.resolve();
    const final = box.enqueue(owner!, event("a", 80_000));
    resolve();
    await Promise.all([first, final]);
    expect(send.mock.calls.map(([e]) => e.playedDurationMs)).toEqual([30_000, 80_000]);
    expect(localStorage.length).toBe(0);
  });

  it("never sends another account's events, including across account backends", async () => {
    const box = make();
    online = false;
    await box.enqueue(owner!, event("a"));
    owner = "liner:alice";
    await box.enqueue(owner, event("b"));
    online = true;
    await box.flush();
    expect(send.mock.calls).toEqual([[event("b"), "liner:alice"]]);
    owner = "hyprr:alice";
    await box.flush();
    expect(send.mock.calls[1]).toEqual([event("a"), "hyprr:alice"]);
  });

  it("retains a failed event and retries with backoff", async () => {
    const box = make();
    send.mockRejectedValueOnce({ status: 503 });
    await box.enqueue(owner!, event("a"));
    expect(localStorage.length).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(localStorage.length).toBe(0);
  });

  it("does not block an unrelated listening event on invalid input", async () => {
    const box = make();
    online = false;
    await box.enqueue(owner!, event("a"));
    await box.enqueue(owner!, event("b"));
    send.mockRejectedValueOnce({ status: 422 });
    online = true;
    await box.flush();
    expect(send.mock.calls.map(([e]) => e.playbackSessionId)).toEqual(["a", "b"]);
    expect(localStorage.length).toBe(1);
  });
  it("does not starve valid records behind a full batch of rejected rows", async () => {
    const box = make();
    online = false;
    for (let i = 0; i < 20; i++) await box.enqueue(owner!, event("bad-" + i));
    await box.enqueue(owner!, event("good"));
    send.mockImplementation(async (e) => {
      if (e.playbackSessionId.startsWith("bad-")) throw { status: 422 };
    });
    online = true;
    await box.flush();
    expect(send.mock.calls).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledWith(event("good"), owner);
    expect(localStorage.length).toBe(20);
  });

});
