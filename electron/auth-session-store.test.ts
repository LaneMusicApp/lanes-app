// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AuthSessionStore } from "./auth-session-store";

it("shares the 503 cooldown between windows and resumes after Retry-After", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lane-auth-test-"));
  vi.useFakeTimers();
  try {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: "DATABASE_UNAVAILABLE" }, {
        status: 503,
        headers: { "Retry-After": "60" },
      }))
      .mockResolvedValueOnce(Response.json({ accessToken: "new-access", refreshToken: "new-refresh" }));
    const cipher = { available: () => false, encrypt: Buffer.from, decrypt: (data: Buffer) => data.toString() };
    const store = new AuthSessionStore(join(dir, "session.json"), cipher, { fetch, syncClock: vi.fn() });
    const current = store.set({ accessToken: "old-access", refreshToken: "old-refresh" });

    const refresh = (windowId: number) => store.refresh("https://api.example.test", "old-refresh", windowId);
    const first = refresh(1);
    expect(refresh(2)).toBe(first);
    expect(await first).toMatchObject({ outcome: "transient", session: current });
    expect(await refresh(2)).toMatchObject({ outcome: "cooldown", session: current });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await refresh(1)).toMatchObject({ outcome: "cooldown" });
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(await refresh(2)).toMatchObject({ outcome: "refreshed", session: { accessToken: "new-access" } });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
