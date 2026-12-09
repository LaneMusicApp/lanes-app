// A small, session-local support buffer. Only controlled values are retained;
// never store track names/IDs, error text, authorization headers or signed URLs.
export type DiagnosticProvider = "lane" | "youtube" | "soundcloud" | "invidious" | "cache" | "other";
export type PlaybackDiagnostic = {
  at: string;
  provider: DiagnosticProvider;
  stage: "resolve" | "probe" | "media" | "start";
  outcome: "ok" | "failed" | "unavailable";
  reason?: "rate-limit" | "timeout" | "network" | "forbidden" | "authentication" | "not-found" | "bot-check" | "decode" | "unsupported" | "autoplay" | "server" | "other";
  httpStatus?: number;
  mediaCode?: number;
};

const MAX_ENTRIES = 40;
const entries: PlaybackDiagnostic[] = [];

export function diagnosticProvider(source: "liner" | "youtube" | "soundcloud" | "invidious" | undefined): DiagnosticProvider {
  return source === "liner" ? "lane" : source ?? "other";
}

export function recordPlaybackDiagnostic(
  provider: DiagnosticProvider,
  stage: PlaybackDiagnostic["stage"],
  outcome: PlaybackDiagnostic["outcome"],
  error?: unknown,
  mediaCode?: number,
  explicitHttpStatus?: number,
): void {
  const message = error instanceof Error ? `${error.name} ${error.message}` : typeof error === "string" ? error : "";
  // Only an explicitly mentioned HTTP response is reported as an HTTP status;
  // resolver errors can carry synthetic status values.
  const status = explicitHttpStatus ?? Number(/\b(?:HTTP\s+|stream url rejected with\s+)([1-5]\d{2})\b/i.exec(message)?.[1]);
  const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
  const safeMediaCode = typeof mediaCode === "number" && Number.isInteger(mediaCode) && mediaCode >= 1 && mediaCode <= 4 ? mediaCode : undefined;
  const reason: PlaybackDiagnostic["reason"] = outcome !== "failed" ? undefined
    : httpStatus === 429 || /rate.limit|too many requests/i.test(message) ? "rate-limit"
    : /bot.check|not a bot|confirm you.re not a bot/i.test(message) ? "bot-check"
    : /notallowederror|autoplay/i.test(message) ? "autoplay"
    : safeMediaCode === 3 ? "decode"
    : safeMediaCode === 4 || /non-audio response|empty audio response/i.test(message) ? "unsupported"
    : /timeout|timed out|deadline/i.test(message) ? "timeout"
    : httpStatus === 403 || /forbidden/i.test(message) ? "forbidden"
    : httpStatus === 401 || /unauthorized|sign in|login required/i.test(message) ? "authentication"
    : httpStatus === 404 || /not found|unavailable|private video|removed/i.test(message) ? "not-found"
    : httpStatus !== undefined && httpStatus >= 500 ? "server"
    : safeMediaCode === 2 || /network|failed to fetch|err_connection|err_name_not_resolved|err_tunnel/i.test(message) ? "network"
    : "other";
  entries.push({ at: new Date().toISOString(), provider, stage, outcome,
    ...(reason ? { reason } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(safeMediaCode !== undefined ? { mediaCode: safeMediaCode } : {}) });
  if (entries.length > MAX_ENTRIES) entries.shift();
}

export function getPlaybackDiagnostics(): PlaybackDiagnostic[] {
  return entries.map(entry => ({ ...entry }));
}
