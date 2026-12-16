import type { ArtistDetails } from "@/shared/contracts";
import { isAbortError } from "@/shared/utils/abort";

function mergeById<T extends { id: string }>(primary: T[], extra: T[]): T[] {
  const seen = new Set<string>();
  return [...primary, ...extra].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function mergeArtistDetails(artist: ArtistDetails, fallback: ArtistDetails): ArtistDetails {
  if (fallback.id !== artist.id) return artist;
  return { ...artist, tracks: mergeById(artist.tracks, fallback.tracks),
    albums: mergeById(artist.albums, fallback.albums).sort((a, b) => (b.year ?? 0) - (a.year ?? 0)),
    singles: mergeById(artist.singles, fallback.singles).sort((a, b) => (b.year ?? 0) - (a.year ?? 0)) };
}

// Start a fallback early while the catalogue provider is loading, publish its
// result as a preview, and reuse the same request for the final merge.
export async function loadArtistWithFallback(
  client: () => Promise<ArtistDetails>,
  server: () => Promise<ArtistDetails>,
  timeoutMs = 4000,
  onFallbackPreview?: (artist: ArtistDetails) => void,
): Promise<ArtistDetails> {
  let clientFinished = false;
  let pending: Promise<ArtistDetails> | undefined;
  const startFallback = () => {
    if (!pending) {
      pending = Promise.resolve().then(server);
      void pending.then(artist => { if (!clientFinished) onFallbackPreview?.(artist); }).catch(() => undefined);
    }
    return pending;
  };
  const early = setTimeout(() => { if (!clientFinished) void startFallback(); }, 1600);
  let artist: ArtistDetails;
  try {
    artist = await client();
  } catch (error) {
    if (isAbortError(error)) throw error;
    return startFallback();
  } finally {
    clientFinished = true;
    clearTimeout(early);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fallback = await Promise.race([
      startFallback(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    return fallback ? mergeArtistDetails(artist, fallback) : artist;
  } catch (error) {
    if (isAbortError(error)) throw error;
    return artist;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
