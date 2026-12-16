import type { ShareEntityType, ShareSnapshot, SharedEntity } from "@/shared/contracts/sharing";
import { usesLocalAppTransport } from "./localAppTransport";
import { decodeLyricsStream } from "./lyricsStream";
import { collectLyricsSources, getPublicLyricsCatalog, lyricsTargets, type LyricsTarget } from "./lyricsSources";
import {
  getAccessToken,
  getAuthSession,
  getSessionExpiryMs,
  getValidAccessToken,
  refreshAuthSession,
  setAuthSession,
  type AuthTokens,
  type AuthUser,
} from "./auth-session";
import { syncServerTime } from "./serverTime";
import { signApiRequest } from "./requestSigner";
import { isHumanCheckMode, runHumanCheck, type HumanCheckAction } from "./humanCheck";
import {
  PowTimeoutError,
  SUPPORTED_POW_ALGORITHM,
  type PowChallenge,
  type PowSolution,
} from "./proofOfWork";
import { solvePow } from "./proofOfWorkRunner";
import { clientCatalog } from "./clientCatalog";
import { getLocalImportHandler } from "./localImports";
import { streamFallbackLyrics } from "@/shared/media/lyrics/fallbackLyrics";
import type { Track } from "@/shared/contracts";
import { telemetry } from "@/shared/telemetry";
import { APP_VERSION } from "@/shared/config/version";
import { diag } from "@/shared/platform/diag";
import type {
  PublicUser,
  UpdateProfileInput,
  UserProfile,
  FollowState,
  LeaderboardResponse,
  DailyMixesResponse,
} from "@/shared/contracts";

import { usePlayerStore } from "@/features/player/store/playerStore";
import { showToast } from "@/shared/ui/Toast";
import { createTranslatorSync, getStoredLocale } from "@/languages";
import {
  isConnectivityFailure,
  isPlaybackPath,
  recordConnectivityFailure,
  statusOf,
  stripQuery,
} from "@/features/connectivity";
import { useConnectivityStore } from "@/features/connectivity/store/connectivityStore";
import { trackPendingWrite } from "./pendingWrites";

function translate(key: string, vars?: Record<string, string | number>) {
  try {
    return createTranslatorSync(getStoredLocale())(key, vars);
  } catch {
    return key;
  }
}

import { getApiBaseUrl, getApiBaseUrlForAuthBackend, getNewAccountApiBaseUrl, LANE_LINK_ORIGIN } from "./baseUrl";
import { asRecord } from "@/shared/utils/json";

function clientVersion(): string {
  const configured = import.meta.env.VITE_CLIENT_VERSION as string | undefined;
  if (configured) return configured;
  const platform = getPlatform();
  return `${APP_VERSION}-${platform === "android" || platform === "ios" ? "capacitor" : typeof window !== "undefined" && window.linerElectron ? "electron" : "web"}`;
}

const DEFAULT_TIMEOUT_MS = 15000;

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  quiet = false,
): Promise<Response> {
  const controller = new AbortController();
  const userSignal = init?.signal;
  let didTimeout = false;

  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  let onUserAbort: (() => void) | null = null;
  if (userSignal) {
    if (userSignal.aborted) {
      clearTimeout(timer);
      controller.abort(userSignal.reason);
    } else {
      onUserAbort = () => {
        clearTimeout(timer);
        controller.abort(userSignal.reason);
      };
      userSignal.addEventListener("abort", onUserAbort);
    }
  }

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    return res;
  } catch (err: any) {
    if (didTimeout) {
      if (!quiet && !useConnectivityStore.getState().visible) {
        showToast(translate("common.error_timeout_title"), "error", {
          id: "network-timeout-toast",
          description: translate("common.error_network"),
        });
      }
      throw new ApiError(
        0,
        "Request timed out. Please check your network connection.",
        "TIMEOUT_ERROR",
      );
    }
    if (userSignal?.aborted) {
      throw err;
    }
    if (!quiet && !useConnectivityStore.getState().visible) {
      showToast(translate("common.error_network_title"), "error", {
        id: "network-error-toast",
        description: translate("common.error_network"),
      });
    }
    throw new ApiError(
      0,
      "Network error. Unable to reach server.",
      "NETWORK_ERROR",
    );
  } finally {
    clearTimeout(timer);
    if (userSignal && onUserAbort) {
      userSignal.removeEventListener("abort", onUserAbort);
    }
  }
}

function getPlatform(): string {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("android")) return "android";
  if (/iphone|ipad|ipod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  if (ua.includes("win")) return "windows";
  if (ua.includes("mac")) return "macos";
  if (ua.includes("linux")) return "linux";
  return "desktop";
}

function getActiveSessionId(): string | undefined {
  try {
    const state = usePlayerStore.getState();
    return state.currentTrack?.id || undefined;
  } catch {
    return undefined;
  }
}

function extractSubFromToken(token: string): string | undefined {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return undefined;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    const payload = JSON.parse(json);
    return typeof payload.sub === "string" && payload.sub.trim().length > 0 ? payload.sub.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function mediaUrl(path: string): string {
  if (!path) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  const apiBaseUrl = getApiBaseUrlForAuthBackend(getAuthSession()?.authBackend);
  return apiBaseUrl + (path.startsWith("/") ? path : "/" + path);
}

// upgrades youtube/google avatar artwork to maximum native resolution (=s0)
export function toMaxQualityAvatarUrl(url: string | undefined): string {
  if (!url) return "";
  if (!/(?:[a-zA-Z0-9_-]+\.googleusercontent\.com|[a-zA-Z0-9_-]+\.ggpht\.com)/i.test(url)) {
    return url;
  }
  if (/=w\d+-h\d+/.test(url)) {
    return url.replace(/=w\d+-h\d+(?:-[a-zA-Z0-9_-]+)*/, "=s0");
  }
  if (/=s\d+/.test(url)) {
    return url.replace(/=s\d+(?:-[a-zA-Z0-9_-]+)*/, "=s0");
  }
  return `${url}=s0`;
}

const inFlightGetRequests = new Map<string, Promise<unknown>>();
const artistCatalogMisses = new Map<string, { error: ApiError; expires: number }>();
const ARTIST_MISS_TTL_MS = 60_000;

async function executeRequest<T>(
  path: string,
  init?: RequestInit,
  allowRefresh = true,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  apiBaseUrl?: string,
  expectedPlaybackOwner?: string,
): Promise<T> {
  const assertPlaybackOwner = () => {
    if (!expectedPlaybackOwner) return;
    const session = getAuthSession();
    if (!session?.user?.id || `${session.authBackend ?? "liner"}:${session.user.id}` !== expectedPlaybackOwner) {
      throw new ApiError(401, "Playback account changed", "PLAYBACK_ACCOUNT_CHANGED");
    }
  };
  assertPlaybackOwner();
  const startTime = performance.now();
  const method = (init?.method ?? "GET").toUpperCase();
  const currentSession = getAuthSession();
  apiBaseUrl ??= getApiBaseUrlForAuthBackend(currentSession?.authBackend);
  let accessToken = allowRefresh ? await getValidAccessToken() : null;

  if (allowRefresh && currentSession?.accessToken && !accessToken && !path.startsWith("/v1/auth/")) {
    const expiryMs = getSessionExpiryMs(currentSession);
    if (expiryMs && expiryMs > Date.now()) {
      accessToken = currentSession.accessToken;
    } else {
      throw new ApiError(0, "Network error during token refresh.", "NETWORK_ERROR");
    }
  }

  // Android sends requests through the native HTTP client, which marks a
  // body-less DELETE as JSON; the server then refuses the empty body. An
  // explicit "{}" works the same everywhere.
  if ((init?.method ?? "GET").toUpperCase() === "DELETE" && init?.body == null) {
    init = { ...init, body: "{}" };
  }
  const rawBody = typeof init?.body === "string" ? init.body : null;
  const signedHeaders = await signApiRequest(method, path, rawBody);
  const hasBody = init?.body != null;
  const extraHeaders = (init?.headers as Record<string, string>) ?? {};
  const { Authorization: _ignoredAuth, ...restHeaders } = extraHeaders;

  const requestId =
    extraHeaders["x-request-id"] ||
    extraHeaders["X-Request-Id"] ||
    (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`);
  const correlationHeaders: Record<string, string> = {
    "x-request-id": requestId,
    "x-client-version": clientVersion(),
    "x-platform": getPlatform(),
  };

  const userId = currentSession?.user?.id || (accessToken ? extractSubFromToken(accessToken) : undefined);
  if (userId) {
    correlationHeaders["x-user-id"] = userId;
  }
  if (currentSession?.user?.username) {
    correlationHeaders["x-user-name"] = currentSession.user.username;
  }

  const activeSessionId = getActiveSessionId();
  if (activeSessionId) {
    correlationHeaders["x-session-id"] = activeSessionId;
  }

  assertPlaybackOwner();
  // An older refresh may have finished after an account switch. Never send
  // a session-bound request using a token that no longer belongs to the store.
  if (expectedPlaybackOwner && accessToken !== getAuthSession()?.accessToken) {
    throw new ApiError(401, "Playback token changed", "PLAYBACK_ACCOUNT_CHANGED");
  }
  let res: Response;
  try {
    res = await fetchWithTimeout(
      apiBaseUrl + path,
      {
        ...init,
        headers: {
          ...(hasBody ? { "Content-Type": "application/json" } : {}),
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...correlationHeaders,
          ...signedHeaders,
          ...restHeaders,
        },
      },
      timeoutMs,
      !!expectedPlaybackOwner,
    );
  } catch (err: any) {
    if (init?.signal?.aborted || err?.name === "AbortError") {
      throw err;
    }
    const durationMs = Math.round(performance.now() - startTime);
    telemetry.trackNetwork(method, path, 0, durationMs, requestId);
    if (!expectedPlaybackOwner && isConnectivityFailure(err) && !isPlaybackPath(path)) {
      recordConnectivityFailure({
        apiBase: apiBaseUrl,
        method,
        path: stripQuery(path),
        status: statusOf(err),
        latencyMs: durationMs,
      });
    }
    throw err;
  }

  // sync server time offset from response Date header
  const dateHeader = res.headers?.get?.("date");
  if (dateHeader) {
    syncServerTime(dateHeader);
  }

  if (res.status === 401 && allowRefresh && !path.startsWith("/v1/auth/")) {
    assertPlaybackOwner();
    const currentSession = getAuthSession();
    // If the token in session store was already rotated by another parallel request,
    // retry immediately with the rotated token without firing duplicate refresh requests
    let nextToken =
      currentSession?.accessToken && currentSession.accessToken !== accessToken
        ? currentSession.accessToken
        : null;

    if (!nextToken && currentSession?.refreshToken) {
      const refreshed = await refreshAuthSession();
      nextToken = refreshed?.accessToken ?? null;
      if (!nextToken && getAuthSession()?.refreshToken) {
        throw new ApiError(
          0,
          "Failed to refresh auth session due to network issue",
          "NETWORK_ERROR",
        );
      }
    }

    if (!nextToken) {
      const durationMs = Math.round(performance.now() - startTime);
      telemetry.trackNetwork(method, path, res.status, durationMs, requestId);
      const body = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const code = typeof body?.code === "string" ? body.code : undefined;
      const message =
        typeof body?.message === "string"
          ? body.message
          : typeof body?.error === "string"
          ? body.error
          : "Unauthorized";
      throw new ApiError(res.status, message, code, requestId);
    }

    const refreshedSignedHeaders = await signApiRequest(method, path, rawBody);
    assertPlaybackOwner();
    if (expectedPlaybackOwner && nextToken !== getAuthSession()?.accessToken) {
      throw new ApiError(401, "Playback token changed", "PLAYBACK_ACCOUNT_CHANGED");
    }
    try {
      res = await fetchWithTimeout(
        apiBaseUrl + path,
        {
          ...init,
          headers: {
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
            ...correlationHeaders,
            ...refreshedSignedHeaders,
            ...restHeaders,
            ...(nextToken ? { Authorization: `Bearer ${nextToken}` } : {}),
          },
        },
        timeoutMs,
        !!expectedPlaybackOwner,
      );
      const retryDateHeader = res.headers?.get?.("date");
      if (retryDateHeader) {
        syncServerTime(retryDateHeader);
      }
    } catch (err) {
      const durationMs = Math.round(performance.now() - startTime);
      telemetry.trackNetwork(method, path, 0, durationMs, requestId);
      if (!expectedPlaybackOwner && isConnectivityFailure(err) && !isPlaybackPath(path)) {
        recordConnectivityFailure({
          apiBase: apiBaseUrl,
          method,
          path: stripQuery(path),
          status: statusOf(err),
          latencyMs: durationMs,
        });
      }
      throw err;
    }
  }

  const durationMs = Math.round(performance.now() - startTime);
  telemetry.trackNetwork(method, path, res.status, durationMs, requestId);

  if (!res.ok) {
    const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
    const cfServer = res.headers.get("server")?.toLowerCase() ?? "";
    const cfRay = res.headers.get("cf-ray") ?? undefined;
    const cloudflareBlocked =
      res.status === 403 &&
      contentType.includes("text/html") &&
      (Boolean(cfRay) || cfServer.includes("cloudflare"));
    let cloudflarePageDetails = "";
    if (cloudflareBlocked) {
      const html = await res.clone().text().catch(() => "");
      const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
        ?.replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const cfErrorCode = html.match(/(?:Error|error)\s+(\d{3,4})/)?.[1];
      cloudflarePageDetails = [title, cfErrorCode ? `Cloudflare error ${cfErrorCode}` : ""]
        .filter(Boolean)
        .join("; ");
      diag(
        `API ${method} ${stripQuery(path)} -> 403 Cloudflare block; cf-ray=${cfRay ?? "unavailable"}${cloudflarePageDetails ? `; ${cloudflarePageDetails}` : ""}`,
      );
    }
    const body = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const resRequestId =
      res.headers?.get?.("x-request-id") ||
      (typeof body.reqId === "string"
        ? body.reqId
        : typeof body.requestId === "string"
        ? body.requestId
        : undefined);

    if (!expectedPlaybackOwner && res.status >= 500) {
      showToast(translate("common.error_server_title"), "error", {
        id: `server-error-${res.status}`,
        description: translate("common.error_server"),
        requestId: resRequestId,
      });
    }

    const apiErr = new ApiError(
      res.status,
      cloudflareBlocked
        ? "The request was blocked by Cloudflare before reaching the Oryva API."
        : typeof body.message === "string" ? body.message : res.statusText,
      cloudflareBlocked
        ? "CLOUDFLARE_BLOCKED"
        : typeof body.code === "string" ? body.code : undefined,
      resRequestId ?? requestId,
      cfRay,
    );
    if (!expectedPlaybackOwner && isConnectivityFailure(apiErr) && !isPlaybackPath(path)) {
      recordConnectivityFailure({
        apiBase: apiBaseUrl,
        method,
        path: stripQuery(path),
        status: res.status,
        ...(apiErr.code ? { code: apiErr.code } : {}),
        latencyMs: durationMs,
      });
    }
    throw apiErr;
  }

  if (res.status === 204) return undefined as unknown as T;
  return res.json() as Promise<T>;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  allowRefresh = true,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  apiBaseUrl?: string,
  expectedPlaybackOwner?: string,
): Promise<T> {
  const resolvedApiBaseUrl = apiBaseUrl ?? getApiBaseUrlForAuthBackend(getAuthSession()?.authBackend);
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "GET" && !expectedPlaybackOwner && !init?.signal && init?.cache !== "no-store") {
    const session = getAuthSession();
    const key = JSON.stringify([resolvedApiBaseUrl, path, allowRefresh, session?.authBackend, session?.user?.id]);
    const inFlight = inFlightGetRequests.get(key);
    if (inFlight) {
      return inFlight as Promise<T>;
    }
    const promise = executeRequest<T>(path, init, allowRefresh, timeoutMs, resolvedApiBaseUrl).finally(() => {
      inFlightGetRequests.delete(key);
    });
    inFlightGetRequests.set(key, promise);
    return promise;
  }
  const promise = executeRequest<T>(path, init, allowRefresh, timeoutMs, resolvedApiBaseUrl, expectedPlaybackOwner);
  return method === "GET" ? promise : trackPendingWrite(promise);
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly requestId?: string,
    public readonly cloudflareRayId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get traceInfo(): string | undefined {
    return this.requestId ? `[reqId: ${this.requestId}]` : undefined;
  }
}

// maps any thrown error to a localized human-friendly message.
// never surfaces raw api bodies, statuses, or technical jargon.
export function resolveApiErrorMessage(
  err: unknown,
  t: (key: string) => string,
  fallbackKey: string,
): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return t("common.error_network");
    if (err.status === 401 || err.status === 403)
      return t("common.error_session_expired");
    if (err.status === 404) return t("common.error_not_found");
    if (err.status === 429) return t("common.error_too_many");
    if (err.status >= 500) return t("common.error_server");
    return t(fallbackKey);
  }
  return t(fallbackKey);
}

// ---- Types from @liner/contracts --------------------------------------------

export type {
  SearchType,
  Cover,
  ApiCover,
  TrackArtist as ApiTrackArtist,
  TrackAlbum as ApiTrackAlbum,
  Track as ApiTrackBase,
  ApiTrack,
  TrackDetails as ApiTrackDetails,
  SearchArtistItem as ApiArtist,
  SearchAlbumItem as ApiAlbum,
  SearchPlaylistItem as ApiPlaylist,
  SearchResult as ApiSearchItem,
  SearchResponse,
  ArtistAlbum as ApiArtistAlbum,
  ArtistRelease as ApiArtistRelease,
  ArtistDetails as ApiArtistDetails,
  AlbumDetails as ApiAlbumDetails,
  CatalogPlaylistDetails as ApiCatalogPlaylistDetails,
  RadioTrack as ApiRadioTrack,
  RadioResponse,
  PlaylistSummary as ApiPlaylistSummary,
  PlaylistDetails as ApiPlaylistDetails,
  UserPlaylist as ApiUserPlaylist,
  UserPlaylistItem as ApiUserPlaylistItem,
  LikedTracksPage as ApiLikedTracksPage,
  LyricsFormat,
  LyricsContentKind,
  LyricsSyncLevel,
  LyricsQuality,
  RawLyricsCandidate,
  LyricsCandidate,
  LyricsStreamEvent,
  ImportReviewReason,
  ImportReview,
  ImportReviewDecision,
  ImportSource,
  ImportJobStatus,
  ImportResult,
  ImportJob,
  ImportedTrack,
  ImportedPlaylist,
  PublicUser,
  UserProfile,
  UpdateProfileInput,
  UserPrivacySettings,
  LeaderboardResponse,
  LeaderboardEntry,
  LeaderboardPeriod,
  LeaderboardType,
  AuthTokens,
  AuthResult,
  PlaybackContextType,
  PlaybackContext,
  RecordPlaybackEventRequest,
  PlaybackHistoryItem,
  PlaybackHistoryResponse,
  WrappedSummary,
  PopularTimeWindow,
  PopularTrackItem,
  PopularTracksResponse,
} from "../contracts";

import type {
  SearchType,
  SearchResponse,
  Track as ApiTrackBase,
  ApiTrackDetails,
  RadioResponse,
  ApiAlbumDetails,
  ApiArtistDetails,
  ApiCatalogPlaylistDetails,
  ApiLikedTracksPage,
  ApiUserPlaylist,
  ApiUserPlaylistItem,
  LyricsStreamEvent,
  ImportJob,
  ImportReview,
  ImportReviewDecision,
  RecordPlaybackEventRequest,
  PlaybackHistoryResponse,
  WrappedSummary,
  PopularTimeWindow,
  PopularTracksResponse,
} from "../contracts";

// ---- Endpoints --------------------------------------------------------------

const RETRYABLE_POW_CODES = new Set(["POW_EXPIRED", "POW_REUSED"]);

interface AuthProof {
  pow?: PowSolution;
  turnstile?: string;
  edge?: boolean;
}

function authBody(proof: AuthProof) {
  return { pow: proof.pow, turnstile: proof.turnstile };
}

function authInit(proof: AuthProof, body: unknown, apiBaseUrl = getApiBaseUrl()): RequestInit {
  return {
    method: "POST",
    body: JSON.stringify(body),
    // Preserve challenge and edge cookies for every authentication request.
    credentials: apiBaseUrl === getNewAccountApiBaseUrl() ? "omit" : "include",
  };
}

function blockedBeforeOurServer(error: unknown): boolean {
  return error instanceof TypeError || statusOf(error) === 0;
}

async function humanCheck(
  challenge: PowChallenge,
  purpose: HumanCheckAction,
  apiBaseUrl: string,
): Promise<string | undefined> {
  const requested = challenge.turnstile?.mode;
  const mode = isHumanCheckMode(requested) ? requested : "off";
  if (mode === "off" && !challenge.turnstile?.edge) return undefined;
  return runHumanCheck(purpose, mode === "off" ? "optional" : mode, apiBaseUrl);
}

async function authProofFor(
  purpose: HumanCheckAction,
  email: string,
  apiBaseUrl: string,
): Promise<AuthProof> {
  let challenge: PowChallenge;
  try {
    challenge = await request<PowChallenge>(
      "/v1/auth/challenge",
      {
        method: "POST",
        body: JSON.stringify({ purpose, email }),
        // The challenge may issue the edge cookie required by login/register.
        // Android's native fetch bridge persists cookies only for credentialed requests.
        credentials: apiBaseUrl === getNewAccountApiBaseUrl() ? "omit" : "include",
      },
      false,
      DEFAULT_TIMEOUT_MS,
      apiBaseUrl,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return {};
    throw error;
  }

  const work =
    challenge.mode === "off" || challenge.algorithm !== SUPPORTED_POW_ALGORITHM
      ? undefined
      : solvePow(challenge);
  void work?.catch(() => undefined);
  const turnstile = await humanCheck(challenge, purpose, apiBaseUrl);
  return {
    pow: await work,
    turnstile,
    edge: challenge.turnstile?.edge === true,
  };
}

async function withAuthProof<T>(
  purpose: HumanCheckAction,
  email: string,
  send: (proof: AuthProof) => Promise<T>,
  apiBaseUrl = getApiBaseUrl(),
): Promise<T> {
  let proof: AuthProof | undefined;
  try {
    proof = await authProofFor(purpose, email, apiBaseUrl);
    return await send(proof);
  } catch (error) {
    const retryable =
      error instanceof PowTimeoutError ||
      (error instanceof ApiError && !!error.code && RETRYABLE_POW_CODES.has(error.code)) ||
      (proof?.edge === true && blockedBeforeOurServer(error));
    if (!retryable) throw error;
    return send(await authProofFor(purpose, email, apiBaseUrl));
  }
}

export type EmailCodePurpose = "register" | "reset";

type EmailAuthCapabilities = { registrationVerification: boolean; passwordReset: boolean };
type EmailCodeReceipt = { challenge: string; retryAfter: number };
type EmailVerification = { challenge: string; code: string };

function emailAuthRequest<T>(path: string, body?: object): Promise<T> {
  const accountApi = getNewAccountApiBaseUrl();
  if (!accountApi) return Promise.reject(new ApiError(0, "Account service is not configured."));
  return request<T>(
    "/v1/auth/" + path,
    body ? { method: "POST", body: JSON.stringify(body) } : undefined,
    false,
    DEFAULT_TIMEOUT_MS,
    accountApi,
  );
}

export const api = {
  async getEmailAuthCapabilities(): Promise<EmailAuthCapabilities> {
    const result = await emailAuthRequest<EmailAuthCapabilities>("email-capabilities");
    return {
      registrationVerification: result?.registrationVerification === true,
      passwordReset: result?.passwordReset === true,
    };
  },

  async requestEmailCode(purpose: EmailCodePurpose, email: string): Promise<EmailCodeReceipt> {
    const receipt = await emailAuthRequest<EmailCodeReceipt>("email-code", { purpose, email });
    if (typeof receipt?.challenge !== "string" || !/^[0-9a-f-]{36}$/.test(receipt.challenge) ||
        !Number.isFinite(receipt.retryAfter) || receipt.retryAfter < 0 || receipt.retryAfter > 3600) {
      throw new ApiError(502, "Invalid email verification response.");
    }
    return receipt;
  },

  resetPassword(email: string, password: string, verification: EmailVerification): Promise<void> {
    return emailAuthRequest("reset-password", { email, password, ...verification });
  },

  createShare(input: { type: ShareEntityType; entityId: string; snapshot: ShareSnapshot }): Promise<{ id: string; url: string }> {
    return request("/v1/shares", { method: "POST", body: JSON.stringify({ ...input, authBackend: getAuthSession()?.authBackend ?? "liner" }) }, true, DEFAULT_TIMEOUT_MS, LANE_LINK_ORIGIN);
  },
  savePlaylistArtwork(playlistId: string, image: string): Promise<{ url: string }> {
    const backend = getAuthSession()?.authBackend ?? "liner";
    return request(`/v1/me/playlist-artwork/${backend}/${encodeURIComponent(playlistId)}`,
      { method: "PUT", body: JSON.stringify({ image }) }, true, DEFAULT_TIMEOUT_MS, LANE_LINK_ORIGIN);
  },
  deletePlaylistArtwork(playlistId: string): Promise<void> {
    const backend = getAuthSession()?.authBackend ?? "liner";
    return request(`/v1/me/playlist-artwork/${backend}/${encodeURIComponent(playlistId)}`,
      { method: "DELETE" }, true, DEFAULT_TIMEOUT_MS, LANE_LINK_ORIGIN);
  },
  getShare(id: string, includeBioPreviews = false): Promise<SharedEntity> {
    return request(`/v1/public/shares/${encodeURIComponent(id)}${includeBioPreviews ? "?bioPreviews=1" : ""}`, { cache: "no-store" }, false, DEFAULT_TIMEOUT_MS, LANE_LINK_ORIGIN);
  },
  getPublicProfileByUsername(username: string, backend = getAuthSession()?.authBackend ?? "liner", exact = true, includeBioPreviews = false): Promise<SharedEntity> {
    const params = new URLSearchParams({ username, backend });
    if (includeBioPreviews) params.set("bioPreviews", "1");
    if (exact) params.set("exact", "1");
    return request(`/v1/public/profile-by-username?${params}`, { cache: "no-store" }, false, DEFAULT_TIMEOUT_MS, LANE_LINK_ORIGIN);
  },
  getPublicPlaylist(id: string): Promise<{ playlist: ApiUserPlaylist; items: ApiUserPlaylistItem[] }> {
    return request(`/v1/public/playlists/${encodeURIComponent(id)}`, undefined, true, DEFAULT_TIMEOUT_MS, LANE_LINK_ORIGIN);
  },
  async login(email: string, password: string): Promise<AuthTokens> {
    const newAccountApi = getNewAccountApiBaseUrl();
    let result: AuthTokens;
    try {
      if (!newAccountApi) throw new ApiError(0, "New account service is not configured.", "NEW_ACCOUNT_API_NOT_CONFIGURED");
      result = await withAuthProof("login", email, (proof) =>
        request<AuthTokens>(
          "/v1/auth/login",
          authInit(proof, { email, password, ...authBody(proof) }, newAccountApi),
          false,
          DEFAULT_TIMEOUT_MS,
          newAccountApi,
        ),
        newAccountApi,
      );
      result = { ...result, authBackend: "hyprr" };
    } catch (error) {
      // Both providers deliberately return the same 401 for an unknown email
      // and a bad password. Also keep legacy accounts usable during a new-store
      // outage; the password must still validate on the legacy API.
      const canTryLegacy = !newAccountApi || (error instanceof ApiError && (
        (error.status === 401 && ["ACCOUNT_NOT_FOUND", "INVALID_CREDENTIALS"].includes(error.code ?? "")) ||
        error.status >= 500 ||
        error.code === "NETWORK_ERROR"
      ));
      if (!canTryLegacy) throw error;
      const legacyApi = getApiBaseUrl();
      result = await withAuthProof("login", email, (proof) =>
        request<AuthTokens>(
          "/v1/auth/login",
          authInit(proof, { email, password, ...authBody(proof) }, legacyApi),
          false,
          DEFAULT_TIMEOUT_MS,
          legacyApi,
        ),
        legacyApi,
      );
      result = { ...result, authBackend: "liner" };
    }
    setAuthSession(result);
    return result;
  },

  async register(
    email: string,
    password: string,
    username: string,
    displayName: string,
    verification?: EmailVerification,
  ): Promise<AuthTokens> {
    const newAccountApi = getNewAccountApiBaseUrl();
    if (!newAccountApi) throw new ApiError(0, "New account service is not configured.", "NEW_ACCOUNT_API_NOT_CONFIGURED");
    const result = await withAuthProof("register", email, (proof) =>
      request<AuthTokens>(
        "/v1/auth/register",
        authInit(proof, {
          email,
          password,
          ...authBody(proof),
          username: username.trim().toLowerCase(),
          displayName: displayName.trim(),
          ...verification,
        }, newAccountApi),
        false,
        DEFAULT_TIMEOUT_MS,
        newAccountApi,
      ),
      newAccountApi,
    );
    const session = { ...result, authBackend: "hyprr" as const };
    setAuthSession(session);
    return session;
  },

  getMe(): Promise<AuthUser> {
    return request<AuthUser>("/v1/me");
  },

  getYoutubeAuthRevision(): Promise<{ revision: number }> {
    return request<{ revision: number }>("/v1/me/youtube-auth-state");
  },

  revokeYoutubeAuthOnOtherDevices(): Promise<{ revision: number }> {
    return request<{ revision: number }>("/v1/me/youtube-auth/sign-out", { method: "POST" });
  },

  updateProfile(data: UpdateProfileInput): Promise<PublicUser> {
    return request<PublicUser>("/v1/me", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  getUserProfile(idOrUsername: string): Promise<UserProfile> {
    return request<UserProfile>(`/v1/users/${encodeURIComponent(idOrUsername)}`, { cache: "no-store" });
  },

  searchUsers(query: string): Promise<UserProfile[]> {
    const params = new URLSearchParams({ q: query });
    return request<UserProfile[]>(`/v1/users/search?${params}`);
  },

  followUser(idOrUsername: string): Promise<FollowState | void> {
    return request<FollowState | void>(`/v1/users/${encodeURIComponent(idOrUsername)}/follow`, {
      method: "POST",
      body: "{}",
    });
  },

  unfollowUser(idOrUsername: string): Promise<FollowState | void> {
    return request<FollowState | void>(`/v1/users/${encodeURIComponent(idOrUsername)}/follow`, {
      method: "DELETE",
      body: "{}",
    });
  },

  getUserFollowers(idOrUsername: string): Promise<UserProfile[]> {
    return request<UserProfile[]>(`/v1/users/${encodeURIComponent(idOrUsername)}/followers`, { cache: "no-store" });
  },

  getUserFollowing(idOrUsername: string): Promise<UserProfile[]> {
    return request<UserProfile[]>(`/v1/users/${encodeURIComponent(idOrUsername)}/following`);
  },

  getUserPlaylists(idOrUsername: string): Promise<{ items: ApiUserPlaylist[] }> {
    return request<{ items: ApiUserPlaylist[] }>(`/v1/users/${encodeURIComponent(idOrUsername)}/playlists`);
  },

  getUserHistory(idOrUsername: string, cursor?: string, limit?: string): Promise<PlaybackHistoryResponse> {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (limit) params.set("limit", limit);
    return request<PlaybackHistoryResponse>(`/v1/users/${encodeURIComponent(idOrUsername)}/history?${params}`);
  },

  getArtistLeaderboard(artistId: string, period = "monthly", limit = 10): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({ period, limit: String(limit) });
    return request<LeaderboardResponse>(`/v1/leaderboards/artist/${encodeURIComponent(artistId)}?${params}`);
  },

  getGlobalLeaderboard(period = "weekly", limit = 20): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({ period, limit: String(limit) });
    return request<LeaderboardResponse>(`/v1/leaderboards/global?${params}`);
  },
  search(q: string, type: SearchType = "all"): Promise<SearchResponse> {
    const params = new URLSearchParams({ q, type });
    return clientCatalog.search(q, type, () => request<SearchResponse>(`/v1/search?${params}`));
  },

  getTrack(id: string): Promise<ApiTrackDetails> {
    return clientCatalog.getTrack(id, () =>
      request<ApiTrackDetails>(`/v1/tracks/${encodeURIComponent(id)}`),
    );
  },

  getRadio(
    id: string,
    options?: {
      history?: string[];
      k?: number;
      drift_rate?: number;
      temperature?: number;
      wave_id?: string;
    },
  ): Promise<RadioResponse> {
    const history = new Set(options?.history ?? []);
    return clientCatalog
      .getRadio(id, options?.k, () => api.getServerRadio(id, options))
      .then((response) => ({ items: response.items.filter((item) => !history.has(item.id)) }));
  },

  getServerRadio(
    id: string,
    options?: {
      history?: string[];
      k?: number;
      drift_rate?: number;
      temperature?: number;
      wave_id?: string;
    },
  ): Promise<RadioResponse> {
    if (options?.history && options.history.length > 0) {
      return request<RadioResponse>(
        `/v1/tracks/${encodeURIComponent(id)}/radio`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options),
        },
      );
    }
    const params = new URLSearchParams();
    if (options?.k) params.set("k", String(options.k));
    if (options?.drift_rate) params.set("drift_rate", String(options.drift_rate));
    if (options?.temperature) params.set("temperature", String(options.temperature));
    if (options?.wave_id) params.set("wave_id", options.wave_id);
    const qs = params.toString();
    return request<RadioResponse>(
      `/v1/tracks/${encodeURIComponent(id)}/radio${qs ? `?${qs}` : ""}`,
    );
  },

  getAlbum(id: string): Promise<ApiAlbumDetails> {
    return clientCatalog.getAlbum(id, () =>
      request<ApiAlbumDetails>(`/v1/albums/${encodeURIComponent(id)}`),
    );
  },

  getArtistImage(id: string): Promise<string | undefined> {
    return clientCatalog.getArtistImage(id);
  },

  getArtist(id: string, onPreview?: (artist: ApiArtistDetails) => void): Promise<ApiArtistDetails> {
    return clientCatalog.getArtist(
      id,
      async () => {
        const session = getAuthSession();
        const key = JSON.stringify([session?.authBackend, session?.user?.id, id]);
        const miss = artistCatalogMisses.get(key);
        if (miss && miss.expires > Date.now()) throw miss.error;
        artistCatalogMisses.delete(key);
        try {
          return await request<ApiArtistDetails>(
            `/v1/artists/${encodeURIComponent(id)}`, undefined,
            session?.authBackend !== "hyprr", DEFAULT_TIMEOUT_MS, getApiBaseUrl(),
          );
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            if (artistCatalogMisses.size >= 256) artistCatalogMisses.delete(artistCatalogMisses.keys().next().value!);
            artistCatalogMisses.set(key, { error, expires: Date.now() + ARTIST_MISS_TTL_MS });
          }
          throw error;
        }
      },
      onPreview,
    );
  },

  getPlaylist(id: string): Promise<ApiCatalogPlaylistDetails> {
    return clientCatalog.getPlaylist(id, () =>
      request<ApiCatalogPlaylistDetails>(`/v1/playlists/${encodeURIComponent(id)}`),
    );
  },

  listLikedTracks(limit = 100, cursor?: string, fresh = false): Promise<ApiLikedTracksPage> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    if (fresh) params.set("fresh", "1");
    return request<ApiLikedTracksPage>(`/v1/me/library/tracks?${params}`);
  },

  getLikedTracksRevision(): Promise<{ revision: string; localLikesDescription: string | null }> {
    return request("/v1/me/library/likes-revision", { cache: "no-store" });
  },

  async likeTrack(id: string, snapshot?: ApiTrackBase): Promise<void> {
    return trackPendingWrite((async () => {
      const track = snapshot ?? await clientCatalog.resolveSnapshot(id);
      return request<void>(
        `/v1/me/library/tracks/${encodeURIComponent(id)}`,
        { method: "PUT", ...(track ? { body: JSON.stringify({ track, trackSnapshot: track }) } : {}) },
      );
    })());
  },

  /** like a track whose metadata is already known (imports): no extra lookup */
  likeTrackSnapshot(id: string, track: ApiTrackBase): Promise<void> {
    return request<void>(
      `/v1/me/library/tracks/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify({ track, trackSnapshot: track }) },
    );
  },

  unlikeTrack(id: string): Promise<void> {
    return request<void>(
      `/v1/me/library/tracks/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },

  async listSavedCollections(
    type: "albums" | "artists" | "playlists",
  ): Promise<{ items: unknown[] }> {
    const response = await request<{ items: unknown[] }>(`/v1/me/library/${type}`, { cache: "no-store" });
    const kind = type === "albums" ? "album" : type === "artists" ? "artist" : "playlist";
    return { items: response.items.flatMap(item => {
      const entry = asRecord(item);
      // The new account service returns the snapshot itself; older servers wrap it by kind.
      const snapshot = asRecord(entry?.[kind]) ?? entry;
      if (typeof snapshot?.id !== "string" || !snapshot.id) return [];
      const title = typeof snapshot.title === "string" && snapshot.title ? snapshot.title : snapshot.id;
      const name = typeof snapshot.name === "string" && snapshot.name ? snapshot.name : title;
      return [{ ...entry, [kind]: { ...snapshot, title, name } }];
    }) };
  },

  // the catalog lives on the client now, so the server can't look a collection up by
  // id any more: send what we know (name / title, cover) or the library shows a blank tile
  saveCollection(
    type: "albums" | "artists" | "playlists",
    id: string,
    snapshot?: Record<string, unknown>,
  ): Promise<void> {
    return request<void>(
      `/v1/me/library/${type}/${encodeURIComponent(id)}`,
      { method: "PUT", ...(snapshot ? { body: JSON.stringify({ snapshot }) } : {}) },
    );
  },

  removeCollection(type: "albums" | "artists" | "playlists", id: string): Promise<void> {
    return request<void>(
      `/v1/me/library/${type}/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },

  listPlaylists(): Promise<{ items: ApiUserPlaylist[] }> {
    return request<{ items: ApiUserPlaylist[] }>("/v1/me/playlists", { cache: "no-store" });
  },

  getUserPlaylist(
    id: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ playlist: ApiUserPlaylist; items: ApiUserPlaylistItem[] }> {
    return request<{
      playlist: ApiUserPlaylist;
      items: ApiUserPlaylistItem[];
    }>(`/v1/me/playlists/${encodeURIComponent(id)}`, { cache: "no-store", signal: options?.signal });
  },

  createPlaylist(input: {
    title: string;
    description?: string;
    isPublic?: boolean;
  }): Promise<ApiUserPlaylist> {
    return request<ApiUserPlaylist>("/v1/me/playlists", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updatePlaylist(
    id: string,
    input: { title?: string; description?: string | null; isPublic?: boolean },
  ): Promise<ApiUserPlaylist> {
    return request<ApiUserPlaylist>(
      `/v1/me/playlists/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },

  deletePlaylist(id: string): Promise<void> {
    return request<void>(`/v1/me/playlists/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async addPlaylistTrack(
    playlistId: string,
    trackId: string,
    snapshot?: ApiTrackBase,
  ): Promise<ApiUserPlaylistItem> {
    const track = snapshot ?? (await clientCatalog.resolveSnapshot(trackId));
    return request<ApiUserPlaylistItem>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: "POST", ...(track ? { body: JSON.stringify({ track, trackSnapshot: track }) } : {}) },
    );
  },

  addPlaylistTrackSnapshots(
    playlistId: string,
    tracks: ApiTrackBase[],
  ): Promise<{ items: ApiUserPlaylistItem[]; added: number; rejected: number }> {
    return request<{ items: ApiUserPlaylistItem[]; added: number; rejected: number }>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/tracks`,
      { method: "POST", body: JSON.stringify({ tracks }) },
      true,
      60_000,
    );
  },

  removePlaylistItem(playlistId: string, itemId: string): Promise<void> {
    return request<void>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    );
  },

  movePlaylistItem(
    playlistId: string,
    itemId: string,
    beforeItemId: string | null,
    revision: number,
  ): Promise<{ playlist: ApiUserPlaylist; items: ApiUserPlaylistItem[] }> {
    return request<{
      playlist: ApiUserPlaylist;
      items: ApiUserPlaylistItem[];
    }>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(itemId)}/move`,
      {
        method: "POST",
        body: JSON.stringify({ beforeItemId, revision }),
      },
    );
  },

  getPlaylistImport(
    importId: string,
  ): Promise<ImportJob> {
    const job = getLocalImportHandler().getJob(importId);
    return job ? Promise.resolve(job) : Promise.reject(new ApiError(404, "Import was not found."));
  },

  getPlaylistImportReview(
    importId: string,
  ): Promise<{ items: ImportReview[] }> {
    return Promise.resolve({ items: getLocalImportHandler().getReview(importId) });
  },

  decidePlaylistImportReview(
    importId: string,
    decisions: ImportReviewDecision[],
    tracks?: Track[],
    title?: string,
    description?: string,
  ): Promise<{ approved: string[]; denied: string[]; finalized?: boolean }> {
    return getLocalImportHandler()
      .finalize(importId, tracks ?? [], title, description)
      .then(({ finalized }) => ({
        approved: decisions.filter((d) => d.decision === "approve").map((d) => d.reviewId),
        denied: decisions.filter((d) => d.decision === "deny").map((d) => d.reviewId),
        finalized,
      }));
  },

  skipPlaylistImportReview(
    importId: string,
    tracks?: Track[],
    title?: string,
    description?: string,
  ): Promise<{ denied: "all"; finalized: boolean }> {
    return getLocalImportHandler()
      .finalize(importId, tracks ?? [], title, description)
      .then(({ finalized }) => ({ denied: "all" as const, finalized }));
  },

  /**
   * Server lyrics first; supplement missing timing or an unavailable server
   * with client-side sources (LRCLIB and YouTube Music).
   */
  async *streamLyrics(
    id: string,
    signal?: AbortSignal,
    hint?: { title: string; artist: string; durationMs?: number },
  ): AsyncGenerator<LyricsStreamEvent> {
    signal?.throwIfAborted();
    let token: string | null = null;
    try {
      token = await getValidAccessToken();
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn("[lyrics] Session refresh unavailable", error);
    }
    const targets = lyricsTargets(
      getApiBaseUrl(), getApiBaseUrlForAuthBackend(getAuthSession()?.authBackend),
      getAuthSession()?.authBackend, token, usesLocalAppTransport(),
      getPublicLyricsCatalog(),
    );
    yield* collectLyricsSources(
      targets.map(target => () => api.streamServerLyrics(id, signal, hint, target)),
      () => streamFallbackLyrics(id, hint, signal),
      signal,
      hint?.durationMs,
    );
  },

  async *streamServerLyrics(
    id: string,
    signal?: AbortSignal,
    hint?: { title: string; artist: string; durationMs?: number },
    target?: LyricsTarget,
  ): AsyncGenerator<LyricsStreamEvent> {
    const hintParams =
      hint?.title.trim() && hint.artist.trim()
        ? new URLSearchParams({
            title: hint.title.trim(),
            artist: hint.artist.trim(),
            ...(hint.durationMs && hint.durationMs > 0 ? { durationMs: String(Math.round(hint.durationMs)) } : {}),
          }).toString()
        : "";
    const providerId = id.replace(/^yt:([a-zA-Z0-9_-]{11})$/, "$1");
    const encodedId = encodeURIComponent(providerId);
    const path = `/v1/tracks/${encodedId}/lyrics${hintParams ? `?${hintParams}` : ""}`;
    const accessToken = target ? target.token : getAuthSession()?.authBackend === "hyprr" ? null : await getValidAccessToken();
    const baseUrl = target?.baseUrl ?? getApiBaseUrl();
    const signedHeaders = target?.publicCatalog ? {} : await signApiRequest("GET", path);
    const requestId =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const correlationHeaders: Record<string, string> = {
      "x-request-id": requestId,
      "x-client-version": clientVersion(),
      "x-platform": getPlatform(),
      "x-session-id": id,
    };

    // The timeout covers the response body too: an accepted SSE connection
    // can otherwise send nothing and keep the local sources from ever running.
    const deadline = AbortSignal.timeout(20_000);
    const localPreview = !target?.publicCatalog && usesLocalAppTransport() && baseUrl === getApiBaseUrl();
    const res = await fetch(
      localPreview
        ? `/__lane/lyrics/${encodedId}${hintParams ? `?${hintParams}` : ""}`
        : `${baseUrl}${path}`,
      {
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        ...(target?.publicCatalog ? { credentials: "omit", redirect: "error" } as const : {}),
        headers: {
          Accept: "application/json, text/event-stream",
          ...(!target?.publicCatalog && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...(target?.publicCatalog ? {} : correlationHeaders),
          ...signedHeaders,
        },
      },
    );

    const lyricsDateHeader = res.headers?.get?.("date");
    if (lyricsDateHeader && !target?.publicCatalog) {
      syncServerTime(lyricsDateHeader);
    }

    if (!res.ok || !res.body) {
      const respReqId = res.headers?.get?.("x-request-id") || requestId;
      throw new ApiError(res.status, res.statusText, undefined, respReqId);
    }

    yield* decodeLyricsStream(res);
  },


  recordPlaybackEvent(payload: RecordPlaybackEventRequest, expectedOwner?: string): Promise<void> {
    return request<void>("/v1/me/playback/events", {
      method: "POST",
      body: JSON.stringify(payload),
    }, true, DEFAULT_TIMEOUT_MS, undefined, expectedOwner);
  },

  getHistory(cursor?: string, limit = 30): Promise<PlaybackHistoryResponse> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    return request<PlaybackHistoryResponse>(`/v1/me/history?${params}`);
  },

  async getWrappedSummary(year: number): Promise<WrappedSummary> {
    if (!Number.isInteger(year) || year < 2000 || year > new Date().getUTCFullYear() + 1) {
      throw new ApiError(400, "Invalid Wrapped year.", "INVALID_INPUT");
    }
    const session = getAuthSession();
    if (!session?.user?.id) throw new ApiError(401, "Sign in to continue.");
    // The legacy Liner backend has not deployed this endpoint.
    if (session.authBackend !== "hyprr") throw new ApiError(404, "Wrapped is unavailable for this account.");
    const owner = `hyprr:${session.user.id}`;
    const result = await request<WrappedSummary>(
      `/v1/me/wrapped?year=${year}`,
      { cache: "no-store" },
      true,
      DEFAULT_TIMEOUT_MS,
      undefined,
      owner,
    );
    const current = getAuthSession();
    if (current?.authBackend !== "hyprr" || current.user.id !== session.user.id) {
      throw new ApiError(401, "Playback account changed", "PLAYBACK_ACCOUNT_CHANGED");
    }
    return result;
  },

  getPopularTracks(
    window: PopularTimeWindow = "7d",
    limit = 50,
  ): Promise<PopularTracksResponse> {
    const params = new URLSearchParams({ window, limit: String(limit) });
    return request<PopularTracksResponse>(`/v1/explore/popular?${params}`);
  },

  getDailyMixes(): Promise<DailyMixesResponse> {
    return request<DailyMixesResponse>("/v1/me/recommendations/daily-mixes");
  },
};
