// When YouTube can't serve a track (region locked for the viewer, or every
// stream host is blocked on the network), look for the same song on SoundCloud.
import { fetchSoundCloudApi, soundCloudTrackId } from "@/shared/media/soundcloud";
import { artistsMatch } from "@/shared/media/matching/artists";
import { normalizeTrackString } from "@/shared/media/matching/phonetic";
import { cleanBaseTitle } from "@/shared/media/matching";
import { parseSoundCloudTrack } from "@/shared/media/soundcloud/soundcloudTrack";
import { playableTranscodings } from "@/shared/media/soundcloud/soundcloudTranscodings";
import { diag } from "@/shared/platform/diag";
import type { PlayableTrack } from "./playbackStream";

const remembered = new Map<string, { ids: string[]; expiresAt: number }>();
const STAND_IN_LIMIT = 3;
const CACHE_TTL_MS = 5 * 60_000;

interface Candidate {
  id: number;
  title: string;
  user: string;
  publisherArtist: string;
  durationMs: number;
  fullDurationMs: number;
  policy: string;
}

function tokens(value: string): Set<string> {
  return new Set(normalizeTrackString(value).split(" ").filter((t) => t.length > 1));
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / a.size;
}

function parse(raw: unknown): Candidate | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const user = (r.user ?? {}) as Record<string, unknown>;
  const meta = (r.publisher_metadata ?? {}) as Record<string, unknown>;
  if (typeof r.id !== "number" || typeof r.title !== "string" || r.streamable === false) return null;
  // Search results sometimes include detailed formats. Reject known previews,
  // encrypted or empty formats, but let the resolver inspect incomplete data.
  const media = r.media as { transcodings?: unknown } | undefined;
  if (Array.isArray(media?.transcodings)) {
    try {
      const track = parseSoundCloudTrack(r);
      if (!track) return null;
      playableTranscodings(track);
    } catch { return null; }
  }
  return {
    id: r.id,
    title: r.title,
    user: typeof user.username === "string" ? user.username : "",
    publisherArtist: typeof meta.artist === "string" ? meta.artist : "",
    durationMs: typeof r.duration === "number" ? r.duration : 0,
    fullDurationMs: typeof r.full_duration === "number" ? r.full_duration : 0,
    policy: typeof r.policy === "string" ? r.policy.toUpperCase() : "ALLOW",
  };
}

function score(track: PlayableTrack, c: Candidate): number {
  // previews (30 s snippets of Go+ tracks) and blocked uploads are useless
  if (c.policy === "SNIP" || c.policy === "BLOCK") return -1;
  if (c.fullDurationMs && c.durationMs && c.fullDurationMs - c.durationMs > 5000) return -1;
  const wantTitle = tokens(cleanBaseTitle(track.title));
  const titleScore = overlap(wantTitle, tokens(c.title));
  if (titleScore < 0.6) return -1;
  const artist = track.artists.split(/,|&| feat\.? | ft\.? /i)[0]?.trim() ?? "";
  const artistOk =
    !artist ||
    artistsMatch(artist, c.publisherArtist) ||
    artistsMatch(artist, c.user) ||
    normalizeTrackString(c.title).includes(normalizeTrackString(artist));
  if (!artistOk) return -1;
  let s = titleScore * 2 + 1;
  if (track.durationMs > 0 && c.durationMs > 0) {
    const delta = Math.abs(track.durationMs - c.durationMs);
    if (delta > 15_000) return -1;
    s += 1 - delta / 15_000;
  }
  return s;
}

/** Ranked matches of the same song. No previews or known unplayable tracks. */
export async function findSoundCloudStandIns(track: PlayableTrack, signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const cached = remembered.get(track.id);
  if (cached && cached.expiresAt > Date.now()) return [...cached.ids];
  const query = `${track.artists.split(",")[0] ?? ""} ${cleanBaseTitle(track.title)}`.trim();
  if (!query) return [];
  const response = await fetchSoundCloudApi("/search/tracks", { q: query, limit: "20" }, { signal });
  if (!response.ok) throw new Error(`SoundCloud search returned HTTP ${response.status}`);
  const body = (await response.json()) as { collection?: unknown[] };
  const ranked: { c: Candidate; s: number }[] = [];
  for (const raw of Array.isArray(body.collection) ? body.collection : []) {
    const c = parse(raw);
    if (!c) continue;
    const s = score(track, c);
    if (s > 0) ranked.push({ c, s });
  }
  const ids = [...new Set(ranked.sort((a, b) => b.s - a.s).map(({ c }) => soundCloudTrackId(c.id)))].slice(0, STAND_IN_LIMIT);
  remembered.delete(track.id);
  remembered.set(track.id, { ids, expiresAt: Date.now() + CACHE_TTL_MS });
  if (remembered.size > 256) remembered.delete(remembered.keys().next().value!);
  diag(`${ids.length} SoundCloud matches for "${track.title}"`);
  return [...ids];
}
