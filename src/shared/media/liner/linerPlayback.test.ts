import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLinerPlaybackPause, resolveLinerStream } from "./linerPlayback";

const mocks = vi.hoisted(() => ({ session: vi.fn(), token: vi.fn(), sign: vi.fn(), fetch: vi.fn() }));
vi.mock("@/shared/api/auth-session", () => ({ getAuthSession: mocks.session, getValidAccessToken: mocks.token }));
vi.mock("@/shared/api/baseUrl", () => ({ getApiBaseUrlForAuthBackend: () => "https://api.example" }));
vi.mock("@/shared/api/requestSigner", () => ({ signApiRequest: mocks.sign }));
vi.mock("@/shared/platform/native", () => ({ isNativeApp: () => false, nativeResponseTiming: () => null }));
vi.mock("@/shared/platform/diag", () => ({ diag: () => {} }));
vi.mock("@/shared/api/serverTime", () => ({ syncServerTime: () => {} }));

const session = { accessToken: "a", authBackend: "lane", user: { id: "one" } };
const stream = { url: "https://audio.example/test", expiresAt: "2099-01-01", mimeType: "audio/ogg", size: 2 };
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.session.mockReturnValue(session);
  mocks.token.mockResolvedValue("a");
  mocks.sign.mockResolvedValue({});
  resetLinerPlaybackPause();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("optional Lane audio lookup", () => {
  it("times out even before auth completes and never sends a late request", async () => {
    let finishToken!: (value: string) => void;
    mocks.token.mockImplementation(() => new Promise(resolve => { finishToken = resolve; }));
    const request = resolveLinerStream("abcdefghijk");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await request).toBeNull();
    finishToken("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("does not use a previous account after switching during request signing", async () => {
    let finishSign!: (value: object) => void;
    mocks.sign.mockImplementation(() => new Promise(resolve => { finishSign = resolve; }));
    const request = resolveLinerStream("abcdefghijk");
    await vi.advanceTimersByTimeAsync(0);
    mocks.session.mockReturnValue({ ...session, accessToken: "b", user: { id: "two" } });
    finishSign({});
    expect(await request).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("recovers from a transient API failure after 30 seconds, not ten minutes", async () => {
    mocks.fetch.mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(stream), { status: 200 }));
    expect(await resolveLinerStream("abcdefghijk")).toBeNull();
    expect(await resolveLinerStream("abcdefghijk")).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await resolveLinerStream("abcdefghijk")).toEqual(stream);
  });

  it("cancels a superseded request instead of treating cancellation as an outage", async () => {
    const controller = new AbortController();
    mocks.fetch.mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(new Response(JSON.stringify(stream)));
    const request = resolveLinerStream("abcdefghijk", controller.signal);
    const rejected = expect(request).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejected;
    expect(await resolveLinerStream("abcdefghijk")).toEqual(stream);
  });
});
