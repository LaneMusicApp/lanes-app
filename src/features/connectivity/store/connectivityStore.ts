import { create } from "zustand";
import { getDiagnosticEndpoints, runAllChecks, type DiagnosticsResult } from "../lib/diagnostics";
import { isPlaybackPath } from "../lib/failureKind";
import { buildOfflineDump, downloadDump, type SaveDumpResult } from "../lib/dump";

export const TRIP_COUNT = 3;
export const TRIP_WINDOW_MS = 60_000;
export const MAX_FAILURES = 20;
export const DISMISS_COOLDOWN_MS = 5 * 60_000;
const AUTO_CHECK_INTERVAL_MS = 30_000;

export interface FailureEntry {
  at: number;
  method: string;
  apiBase?: string;
  path: string;
  status?: number;
  code?: string;
  latencyMs: number;
}

interface ConnectivityState {
  tripped: boolean;
  visible: boolean;
  dismissedUntil: number;
  running: boolean;
  checks: DiagnosticsResult["checks"];
  main: DiagnosticsResult["main"];
  endpoints: DiagnosticsResult["endpoints"] | null;
  failingApiBase?: string;
  failures: FailureEntry[];
  lastRunAt?: number;
  lastSavedDumpPath: string | null;
  recordFailure: (entry: Omit<FailureEntry, "at">) => void;
  runDiagnostics: () => Promise<void>;
  retry: () => Promise<void>;
  runAndSaveDump: () => Promise<SaveDumpResult>;
  reset: () => void;
}

export const useConnectivityStore = create<ConnectivityState>((set, get) => ({
  tripped: false,
  visible: false,
  dismissedUntil: 0,
  running: false,
  checks: [],
  main: null,
  endpoints: null,
  failingApiBase: undefined,
  failures: [],
  lastRunAt: undefined,
  lastSavedDumpPath: null,

  recordFailure: (entry) => {
    if (isPlaybackPath(entry.path)) return;
    const at = Date.now();
    const failures = [...get().failures, { ...entry, at }].slice(-MAX_FAILURES);
    const recent = failures.filter((f) => f.apiBase === entry.apiBase && at - f.at <= TRIP_WINDOW_MS).length;
    const state = get();
    if (recent >= TRIP_COUNT && at >= state.dismissedUntil) {
      const changed = !state.tripped || state.failingApiBase !== entry.apiBase;
      set({ failures, tripped: true, visible: true, failingApiBase: entry.apiBase });
      if (changed || (at - (state.lastRunAt ?? 0) >= AUTO_CHECK_INTERVAL_MS)) {
        void get().runDiagnostics();
      }
    } else {
      set({ failures });
    }
  },

  runDiagnostics: async () => {
    if (get().running) return;
    set({ running: true });
    const failingApiBase = get().failingApiBase;
    try {
      const { checks, main, endpoints } = await runAllChecks(failingApiBase);
      set({ checks, main, endpoints, lastRunAt: Date.now() });
      const apiOk = checks.some((c) => c.id === "api" && c.status === "ok");
      if (apiOk && get().tripped && get().failingApiBase === failingApiBase) {
        set({ tripped: false, visible: false, failures: [], failingApiBase: undefined });
      }
    } finally {
      set({ running: false });
      if (get().tripped && get().failingApiBase !== failingApiBase) void get().runDiagnostics();
    }
  },

  retry: async () => {
    await get().runDiagnostics();
  },

  // manual trigger from settings: runs every probe and saves the dump file
  // straight away, without showing the wall.
  runAndSaveDump: async () => {
    await get().runDiagnostics();
    const state = get();
    try {
      const result = await downloadDump(
        buildOfflineDump({
          checks: state.checks,
          failures: state.failures,
          main: state.main,
          endpoints: state.endpoints ?? getDiagnosticEndpoints(state.failingApiBase),
        }),
      );
      if (result.filePath) {
        set({ lastSavedDumpPath: result.filePath });
      }
      return result;
    } catch (err) {
      return { success: false, error: String(err) };
    }
  },

  reset: () => {
    set({
      tripped: false,
      visible: false,
      dismissedUntil: Date.now() + DISMISS_COOLDOWN_MS,
      // Keep failure evidence for a manually saved support report.
    });
  },
}));

export function recordConnectivityFailure(entry: Omit<FailureEntry, "at">): void {
  if (isPlaybackPath(entry.path)) return;
  try {
    useConnectivityStore.getState().recordFailure(entry);
  } catch {
  }
}
