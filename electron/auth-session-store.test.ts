// @vitest-environment node
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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

    const refresh = (windowId: number) => store.refresh("https://lane-app.site", "old-refresh", windowId);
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

it("only refreshes against the authenticated account backend and rejects redirects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lane-auth-test-"));
  try {
    const fetch = vi.fn().mockResolvedValue(Response.json({ accessToken: "new", refreshToken: "next" }));
    const store = new AuthSessionStore(join(dir, "session.json"), { available: () => false, encrypt: Buffer.from, decrypt: b => b.toString() }, { fetch, syncClock: vi.fn() });
    store.set({ accessToken: "a", refreshToken: "r", authBackend: "hyprr" });
    for (const url of ["https://evil.example", "https://lane-app.site", "https://lane-account-api.nidenseekn.workers.dev.evil.example", "http://localhost:1234"]) {
      expect(await store.refresh(url)).toMatchObject({ outcome: "transient", reason: "untrusted api base url" });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect((await store.refresh("https://lane-account-api.nidenseekn.workers.dev/")).outcome).toBe("refreshed");
    expect(fetch).toHaveBeenCalledWith("https://lane-account-api.nidenseekn.workers.dev/v1/auth/refresh", expect.objectContaining({ redirect: "error" }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("migrates a plaintext session and keeps it usable in memory without a keyring", () => {
  const dir = mkdtempSync(join(tmpdir(), "lane-auth-test-"));
  const file = join(dir, "session.json");
  const session = { accessToken: "a", refreshToken: "r" };
  const deps = { fetch: vi.fn(), syncClock: vi.fn() };
  try {
    const old = JSON.stringify({ encrypted: false, data: Buffer.from(JSON.stringify(session)).toString("base64") });
    writeFileSync(file, old);
    const store = new AuthSessionStore(file, { available: () => false, encrypt: Buffer.from, decrypt: b => b.toString() }, deps);
    expect(store.get()).toEqual(session);
    expect(existsSync(file)).toBe(false);
    store.set(session);
    expect(store.get()).toEqual(session);
    expect(existsSync(file)).toBe(false);

    writeFileSync(file, old);
    const cipher = { available: () => true, encrypt: (v: string) => Buffer.from("sealed:" + v), decrypt: (b: Buffer) => b.toString().slice(7) };
    const secure = new AuthSessionStore(file, cipher, deps);
    expect(secure.get()).toEqual(session);
    expect(JSON.parse(readFileSync(file, "utf8")).encrypted).toBe(true);
    expect(new AuthSessionStore(file, cipher, deps).get()).toEqual(session);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("keeps a rotated-but-lost session across separate refresh calls, then recovers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oryva-auth-test-"));
  vi.useFakeTimers();
  try {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError("ERR_CONNECTION_RESET"))
      .mockResolvedValueOnce(Response.json({ code: "INVALID_REFRESH_TOKEN" }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ code: "INVALID_REFRESH_TOKEN" }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ accessToken: "new", refreshToken: "next" }));
    const store = new AuthSessionStore(join(dir, "session.json"),
      { available: () => false, encrypt: Buffer.from, decrypt: b => b.toString() }, { fetch, syncClock: vi.fn() });
    store.set({ accessToken: "a", refreshToken: "r" });
    const first = store.refresh("https://lane-app.site");
    await vi.advanceTimersByTimeAsync(300);
    expect(await first).toMatchObject({ outcome: "transient" });
    await vi.advanceTimersByTimeAsync(10000);
    expect(await store.refresh("https://lane-app.site")).toMatchObject({ outcome: "transient", session: { refreshToken: "r" } });
    await vi.advanceTimersByTimeAsync(10000);
    expect(await store.refresh("https://lane-app.site")).toMatchObject({ outcome: "refreshed", session: { refreshToken: "next" } });
  } finally { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); }
});
