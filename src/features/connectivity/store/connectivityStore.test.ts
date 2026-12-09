import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DISMISS_COOLDOWN_MS, useConnectivityStore } from "./connectivityStore";

const mocks = vi.hoisted(() => ({ runAllChecks: vi.fn() }));
vi.mock("../lib/diagnostics", () => ({ getDiagnosticEndpoints: vi.fn(), runAllChecks: mocks.runAllChecks }));
vi.mock("../lib/dump", () => ({ buildOfflineDump: vi.fn(), downloadDump: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  useConnectivityStore.setState({
    tripped: false, visible: false, running: false, dismissedUntil: 0,
    checks: [], main: null, endpoints: null, failingApiBase: undefined, failures: [], lastRunAt: undefined,
  });
  mocks.runAllChecks.mockReset().mockResolvedValue({ checks: [{ id: "api", status: "failed" }], main: null, endpoints: null });
});
afterEach(() => { vi.useRealTimers(); });

function record() {
  useConnectivityStore.getState().recordFailure({ method: "GET", path: "/v1/profile", apiBase: "https://api.example", latencyMs: 2000, status: 503 });
}
function trip() { record(); record(); record(); }

it("keeps the player accessible after dismissing the outage wall while preserving evidence", async () => {
  trip();
  await vi.advanceTimersByTimeAsync(0);
  expect(useConnectivityStore.getState().visible).toBe(true);
  useConnectivityStore.getState().reset();
  trip();
  expect(useConnectivityStore.getState().visible).toBe(false);
  expect(useConnectivityStore.getState().failures).toHaveLength(6);
  expect(mocks.runAllChecks).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(DISMISS_COOLDOWN_MS);
  trip();
  expect(useConnectivityStore.getState().visible).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
});

it("does not restart automatic diagnostics for each repeated failed request", async () => {
  trip();
  await vi.advanceTimersByTimeAsync(0);
  trip();
  expect(mocks.runAllChecks).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_000);
  record();
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.runAllChecks).toHaveBeenCalledTimes(2);
});
