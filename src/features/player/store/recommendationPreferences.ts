import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Track } from "@/shared/types";

type PreferenceKind = "tracks" | "artists";

interface RecommendationPreferences {
  tracks: Record<string, true>;
  artists: Record<string, true>;
  toggle: (kind: PreferenceKind, key: string) => void;
}

export const useRecommendationPreferences = create<RecommendationPreferences>()(persist(
  set => ({
    tracks: {},
    artists: {},
    toggle: (kind, key) => set(state => {
      const entries = { ...state[kind] };
      if (Object.hasOwn(entries, key)) delete entries[key];
      else entries[key] = true;
      return { [kind]: entries };
    }),
  }),
  { name: "lane-recommendation-preferences" },
));

export function recommendationArtistKey(name: string): string {
  return `name:${name.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ")}`;
}

export function canRecommend(
  track: Track,
  { tracks, artists }: Pick<RecommendationPreferences, "tracks" | "artists"> = useRecommendationPreferences.getState(),
): boolean {
  if (Object.hasOwn(tracks, `id:${track.id}`)) return false;
  const names = track.artistList?.length ? track.artistList.map(artist => artist.name) : track.artists.split(",");
  return !names.some(name => Object.hasOwn(artists, recommendationArtistKey(name)));
}
