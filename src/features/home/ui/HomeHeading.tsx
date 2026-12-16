import { AlbumFill, FireFill, HistoryLine, PlaylistFill, SparklesFill, TrophyFill } from "@mingcute/react";
import { LuGlobe } from "react-icons/lu";

export type HomeSectionKind = "daily" | "countries" | "trends" | "releases" | "listening" | "continue" | "allTime" | "albums" | "playlists";

const icons = {
  daily: SparklesFill,
  countries: LuGlobe,
  trends: FireFill,
  releases: AlbumFill,
  listening: FireFill,
  continue: HistoryLine,
  allTime: TrophyFill,
  albums: AlbumFill,
  playlists: PlaylistFill,
} as const;
const colors: Record<HomeSectionKind, string> = {
  daily: "#be9aff",
  countries: "#45c8bd",
  trends: "#ff7347",
  releases: "#36bceb",
  listening: "#ffb53b",
  continue: "#86aaff",
  allTime: "#f5c53f",
  albums: "#42d694",
  playlists: "#f482b1",
};

/** The first word remains the regular text color; the remainder follows the current theme. */
export function splitHomeTitle(title: string): [string, string] {
  const match = title.match(/^(\S+)(\s+.+)$/u);
  return match ? [match[1], match[2]] : ["", title];
}

export function HomeHeadingText({ title }: { title: string }) {
  const [base, accent] = splitHomeTitle(title);
  return <>{base}<span className="home-heading-accent">{accent}</span></>;
}

export function HomeSectionIcon({ kind }: { kind: HomeSectionKind }) {
  const Icon = icons[kind];
  return <span aria-hidden="true" className="home-section-icon flex size-5 shrink-0 items-center justify-center"
    style={{ color: colors[kind] }}>
    <Icon className="size-5" />
  </span>;
}
