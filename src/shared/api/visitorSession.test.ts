import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/shared/platform/native", () => ({ isNativeApp: () => false }));
vi.mock("./baseUrl", () => ({ getApiBaseUrl: () => "https://api.example" }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });
it("releases a stalled shared visitor lookup and retries only after a short cooldown", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(new Response("Cgsabcdefghijklmnopqrstuvwxyz"));
  vi.stubGlobal("fetch", fetch);
  const { getClientVisitorData } = await import("./visitorSession");
  const a = getClientVisitorData();
  const b = getClientVisitorData();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(await a).toBe("");
  expect(await b).toBe("");
  expect(await getClientVisitorData()).toBe("");
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await getClientVisitorData()).toBe("Cgsabcdefghijklmnopqrstuvwxyz");
  expect(fetch).toHaveBeenCalledTimes(2);
});
