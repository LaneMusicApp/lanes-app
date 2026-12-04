import type { Track } from "@/shared/types";

export type PlaylistSort = "default" | "date" | "title" | "duration" | "popularity";

function addedTime(track: Track, isLikesMode: boolean): number {
  const date = isLikesMode ? track.likedAt : track.playlistAddedAt;
  const time = typeof date === "number" ? date : Date.parse(date ?? "");
  return Number.isFinite(time) ? time : -Infinity;
}

export function sortPlaylistTracks(tracks: Track[], sort: PlaylistSort, locale: string, isLikesMode: boolean): Track[] {
  switch (sort) {
    case "default":
      return tracks;
    case "date":
      return tracks
        .map(track => ({ track, time: addedTime(track, isLikesMode) }))
        .sort((a, b) => b.time - a.time)
        .map(({ track }) => track);
    case "title": {
      const { compare } = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
      return [...tracks].sort((a, b) => compare(a.title, b.title));
    }
    case "duration":
      return [...tracks].sort((a, b) => (a.durationMs || Infinity) - (b.durationMs || Infinity));
    case "popularity":
      return [...tracks].sort((a, b) => (b.plays ?? b.playCount) - (a.plays ?? a.playCount));
  }
}
