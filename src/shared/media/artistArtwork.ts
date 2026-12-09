/** Some catalogs return a stock silhouette as a real artist image. */
export function isArtistArtwork(url?: string | null): url is string {
  return !!url?.trim() && !/(?:^|[\/_-])default[_-]?(?:avatar|artwork|profile|user)(?:[_./-]|$)/i.test(url);
}

interface ArtworkCandidate {
  cover?: { url: string };
  releaseDate?: string;
  year?: number;
}

/** Prefer the newest known release, including a standalone upload. Undated
 * catalog entries retain provider order and never outrank dated releases. */
export function latestReleaseArtwork(releases: ArtworkCandidate[], tracks: ArtworkCandidate[] = []): string {
  const candidates = [...releases, ...tracks].filter(item => isArtistArtwork(item.cover?.url));
  const date = (item: ArtworkCandidate) => {
    const parsed = item.releaseDate ? Date.parse(item.releaseDate.replaceAll("/", "-")) : NaN;
    return Number.isFinite(parsed) ? parsed : item.year ? Date.UTC(item.year, 0, 1) : -Infinity;
  };
  return candidates.sort((a, b) => date(b) - date(a))[0]?.cover?.url ?? "";
}
