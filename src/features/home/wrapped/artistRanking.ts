import type { WrappedSummary } from "@/shared/contracts/history";

type Artist = WrappedSummary["topArtists"][number];
export type WrappedArtist = Artist & { estimated: boolean };

const nameKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const usableKey = (key: string) => !!key && !key.startsWith("name:") && !["unknown", "null", "undefined"].includes(key.toLowerCase());

/**
 * A safety net for old servers that grouped provider IDs and name-only rows
 * separately. Combining their reported counts is an estimate: old responses
 * don't disclose whether the same playback was recorded under both IDs.
 */
export function rankWrappedArtists(rows: readonly Artist[]): WrappedArtist[] {
  const groups = new Map<string, WrappedArtist & { keys: Set<string> }>();
  for (const row of rows) {
    if (typeof row.name !== "string" || !row.name.trim()) continue;
    const name = nameKey(row.name);
    if (!name || name === "unknown artist") continue;
    const key = row.artist_key || "name:" + name;
    const plays = Number.isFinite(row.plays) ? Math.max(0, row.plays) : 0;
    const ms = Number.isFinite(row.ms) ? Math.max(0, row.ms) : 0;
    const group = groups.get(name);
    if (!group) {
      groups.set(name, { ...row, artist_key: key, name: row.name.trim(), plays, ms, estimated: false, keys: new Set([key]) });
      continue;
    }
    // A duplicated response row with the same ID isn't a separate listen.
    if (!group.keys.has(key)) {
      group.plays += plays;
      group.ms += ms;
      group.keys.add(key);
      group.estimated = true;
    }
    if (!usableKey(group.artist_key) && usableKey(key)) {
      group.artist_key = key;
      group.name = row.name.trim();
    }
  }
  return [...groups.values()].map(({ keys: _, ...artist }) => artist)
    .sort((a, b) => b.plays - a.plays || b.ms - a.ms || a.name.localeCompare(b.name));
}
