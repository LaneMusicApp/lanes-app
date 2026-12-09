import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/shared/api";
import UserAvatar from "@/shared/ui/UserAvatar";
import { profileLinkIds, splitProfileBio } from "../../../../sharing/profile-links.mjs";

type Preview = { displayName: string; username: string; avatarUrl: string };
type PreviewState = { bio: string; profiles: Record<string, Preview> };

export function hasProfileBioLinks(bio: string): boolean {
  return splitProfileBio(bio).some(part => part.type === "link");
}

export default function ProfileBio({ bio }: { bio: string }) {
  const parts = useMemo(() => splitProfileBio(bio), [bio]);
  const [state, setState] = useState<PreviewState>({ bio: "", profiles: {} });
  useEffect(() => {
    let active = true;
    setState({ bio, profiles: {} });
    for (const id of profileLinkIds(parts)) {
      // The public share endpoint revalidates the target's privacy. Never
      // resolve a profile link by its sender or a stale, stored snapshot.
      void api.getShare(id).then(share => {
        if (!active || share.id !== id || share.type !== "profile" || !share.profile) return;
        const { displayName, username, avatarUrl } = share.profile;
        setState(previous => previous.bio === bio
          ? { bio, profiles: { ...previous.profiles, [id]: { displayName, username, avatarUrl } } }
          : previous);
      }).catch(() => { /* Keep the original URL accessible. */ });
    }
    return () => { active = false; };
  }, [bio, parts]);

  return <span className="lane-profile-bio-content">{parts.map((part, index) => {
    if (part.type === "text") return <span key={index}>{part.text}</span>;
    const profile = state.bio === bio ? state.profiles[part.id] : undefined;
    if (!profile) return <a key={index} className="lane-bio-link" href={part.url} target="_blank" rel="noopener noreferrer">{part.url}</a>;
    const name = profile.displayName?.trim() || profile.username?.trim() || "Lane";
    return <Link key={index} to={`/user?share=${encodeURIComponent(part.id)}`} className="lane-bio-account" title={profile.username ? `@${profile.username}` : name}>
      <UserAvatar user={profile} size={22} className="lane-bio-account-avatar" />
      <span className="lane-bio-account-name">{name}</span>
    </Link>;
  })}</span>;
}
