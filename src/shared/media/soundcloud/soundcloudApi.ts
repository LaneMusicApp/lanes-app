import { getSoundCloudClientId, refreshSoundCloudClientId, rememberSoundCloudClientId } from "./soundcloudClientId";
import { getApiBaseUrl } from "@/shared/api/baseUrl";

export const SOUNDCLOUD_API = "https://api-v2.soundcloud.com";

export interface SoundCloudRequestOptions { signal?: AbortSignal }
export function prefersSoundCloudRelay(): boolean {
  const runtime = typeof window === "undefined" ? null : window as Window & { linerElectron?: unknown; Capacitor?: { isNativePlatform?: () => boolean } };
  const native = Boolean(runtime?.Capacitor?.isNativePlatform?.());
  return native || Boolean(runtime && runtime.location.protocol === "http:" && !runtime.isSecureContext && !runtime.linerElectron);
}
export async function fetchSoundCloudArtist(userId: string, signal?: AbortSignal): Promise<{ user: Record<string, unknown>; topTracks: unknown[]; uploads: unknown[]; releases: unknown[] }> {
  if (!/^\d{1,20}$/.test(userId)) throw new Error("Invalid SoundCloud artist ID");
  const response = await fetch(`${getApiBaseUrl()}/v1/public/soundcloud/artists/${userId}`, { signal: boundedSignal(signal, 20_000), credentials: "omit" });
  if (!response.ok) throw new Error(`SoundCloud artist relay failed (${response.status})`);
  const body = await response.json();
  if (String(body?.user?.id) !== userId || ![body.topTracks, body.uploads, body.releases].every(Array.isArray)) throw new Error("Invalid SoundCloud artist response");
  return body;
}

function isClientIdRejection(status: number): boolean { return status === 401 || status === 403; }

function buildUrl(pathOrUrl: string, params: Record<string, string>, clientId: string): string {
  const url = new URL(pathOrUrl, SOUNDCLOUD_API);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  url.searchParams.set("client_id", clientId);
  return url.toString();
}

function boundedSignal(parent: AbortSignal | undefined, timeout: number): AbortSignal {
  const deadline = AbortSignal.timeout(timeout);
  return parent ? AbortSignal.any([parent, deadline]) : deadline;
}

async function directRequest(pathOrUrl: string, params: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  let clientId = await getSoundCloudClientId(undefined, signal);
  let response = await fetch(buildUrl(pathOrUrl, params, clientId), { signal, credentials: "omit" });
  if (isClientIdRejection(response.status)) {
    const refreshed = await refreshSoundCloudClientId(clientId, signal);
    if (refreshed) {
      clientId = refreshed;
      response = await fetch(buildUrl(pathOrUrl, params, clientId), { signal, credentials: "omit" });
    }
  }
  if (response.ok) rememberSoundCloudClientId(clientId);
  return response;
}

export async function fetchSoundCloudApi(
  pathOrUrl: string,
  params: Record<string, string> = {},
  options: SoundCloudRequestOptions = {},
): Promise<Response> {
  const { signal } = options;
  // Playback and album endpoints retain the direct transport. Artist pages
  // use the separate bounded aggregate relay above.
  if (pathOrUrl !== "/search/tracks") return directRequest(pathOrUrl, params, signal);
  const proxy = () => fetch(`${getApiBaseUrl()}/v1/public/soundcloud/search/tracks?${new URLSearchParams(params)}`, { signal: boundedSignal(signal, 16_000), credentials: "omit" });
  const direct = () => directRequest(pathOrUrl, params, boundedSignal(signal, 12_000));
  const attempts = prefersSoundCloudRelay() ? [proxy, direct] : [direct, proxy];
  let last: Response | undefined;
  let error: unknown;
  for (const attempt of attempts) {
    signal?.throwIfAborted();
    try {
      const response = await attempt();
      last = response;
      if (response.ok) {
        const body = await response.clone().json().catch(() => null);
        if (Array.isArray(body?.collection)) return response;
        last = undefined;
        error = new Error("Invalid SoundCloud search response");
      } else if (response.status === 429) return response;
    } catch (cause) { error = cause; }
  }
  signal?.throwIfAborted();
  if (last) return last;
  throw error ?? new Error("SoundCloud search unavailable");
}
