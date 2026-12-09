import { useTranslation } from "@/languages";

export interface ProfileStatsData {
  followersCount?: number | null;
  followingCount?: number | null;
  showFollowing?: boolean;
  listenedDurationMs?: number | null;
  likedTracksCount?: number | null;
  onOpenFollowers?: () => void;
  onOpenFollowing?: () => void;
}

export default function ProfileStats({ followersCount, followingCount, showFollowing = false, listenedDurationMs, likedTracksCount, onOpenFollowers, onOpenFollowing }: ProfileStatsData) {
  const { t, locale } = useTranslation();
  const number = (value?: number | null) => value == null || !Number.isFinite(value) ? "—" : new Intl.NumberFormat(locale).format(Math.max(0, value));
  const duration = () => {
    if (listenedDurationMs == null || !Number.isFinite(listenedDurationMs)) return "—";
    const minutes = Math.floor(Math.max(0, listenedDurationMs) / 60000);
    const hours = Math.floor(minutes / 60);
    const unit = (value: number, name: "hour" | "minute") => new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
    return hours ? `${unit(hours, "hour")} ${unit(minutes % 60, "minute")}` : unit(minutes, "minute");
  };
  const stat = (label: string, value: string, onClick?: () => void) => <div
    role={onClick ? "button" : undefined}
    tabIndex={onClick ? 0 : undefined}
    aria-label={onClick ? `${label} ${value}` : undefined}
    onClick={onClick}
    onKeyDown={event => {
      if (!onClick || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      onClick();
    }}>
    <dt>{label}</dt><dd>{value}</dd>
  </div>;
  return <dl className={`lane-profile-stats${showFollowing ? " has-following" : ""}`}>
    <div><dt>{t("settings.profile.listening_time")}</dt><dd>{duration()}</dd></div>
    <div><dt>{t("settings.profile.liked_tracks")}</dt><dd>{number(likedTracksCount)}</dd></div>
    {stat(t("settings.profile.followers"), number(followersCount), onOpenFollowers)}
    {showFollowing && stat(t("settings.profile.following"), number(followingCount), onOpenFollowing)}
  </dl>;
}
