import { afterEach, describe, expect, it, vi } from "vitest";
import { runAllChecks, getDiagnosticEndpoints } from "./diagnostics";
import { isLikelyNetworkRestriction } from "./failureKind";
import { getApiBaseUrl, getNewAccountApiBaseUrl } from "@/shared/api/baseUrl";

const session = vi.hoisted(() => ({ authBackend: "hyprr" }));
vi.mock("@/shared/api/auth-session", () => ({ getAuthSession: () => session }));
vi.mock("@/shared/utils/share", () => ({ SHARE_BASE_URL: "https://lane-app.site" }));

afterEach(() => vi.unstubAllGlobals());

describe("connectivity diagnostics", () => {
  it("probes the current account API and reports the failing host despite a healthy link server", async () => {
    const api = getNewAccountApiBaseUrl();
    const fetch = vi.fn(async (url: string) => new Response(null, { status: url === `${api}/health` ? 503 : 200 }));
    vi.stubGlobal("fetch", fetch);
    const result = await runAllChecks();
    expect(result.endpoints.api).toBe(api);
    expect(result.checks.find(c => c.id === "api")).toMatchObject({ host: new URL(api).hostname, status: "fail", detail: "HTTP 503" });
    expect(result.checks.find(c => c.id === "link")?.status).toBe("ok");
    expect(fetch).toHaveBeenCalledWith(`${api}/health`, expect.objectContaining({ cache: "no-store" }));
    expect(result.checks.filter(c => c.id === "control").map(c => c.host)).toEqual(["music.youtube.com", "soundcloud.com"]);
  });

  it("checks explicitly failing legacy API even with a modern account and deduplicates health requests", async () => {
    const api = getApiBaseUrl();
    const fetch = vi.fn(async (_url: string) => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const result = await runAllChecks(api);
    expect(result.endpoints.api).toBe(api);
    expect(fetch.mock.calls.filter(([url]) => url === `${api}/health`)).toHaveLength(1);
    expect(getDiagnosticEndpoints().api).toBe(getNewAccountApiBaseUrl());
  });

  it("does not count the same host twice as evidence of network filtering", () => {
    expect(isLikelyNetworkRestriction([
      { id: "device", status: "ok" },
      { id: "api", host: "lane-app.site", status: "fail" },
      { id: "link", host: "lane-app.site", status: "fail" },
      { id: "covers", host: "covers.tryliner.fun", status: "fail" },
    ])).toBe(false);
  });
});
