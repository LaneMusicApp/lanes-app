import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, toClientTrack } from "@/shared/api";
import { playerEngine } from "@/features/player";
import { useTranslation } from "@/languages";
import { showToast } from "@/shared/ui/Toast";
import { artistHref } from "@/shared/media/artistIdentity";
import UserAvatar from "@/shared/ui/UserAvatar";
import type { BioLinkPreview } from "@/shared/contracts/sharing";
import { profileLinkIds, splitProfileBio } from "../../../../sharing/profile-links.mjs";

type Preview = BioLinkPreview;
type PreviewState = { bio: string; links: Record<string, Preview | null> };

export function hasProfileBioLinks(bio: string): boolean {
  return splitProfileBio(bio).some(part => part.type === "link");
}

export default function ProfileBio({ bio, editable = false, initialPreviews }: { bio: string; editable?: boolean; initialPreviews?: BioLinkPreview[] }) {
  const { t } = useTranslation();
  const parts = useMemo(() => splitProfileBio(bio), [bio]);
  const prepared = useMemo(() => new Map((initialPreviews ?? []).map(item => [item.id, item])), [initialPreviews]);
  const [state, setState] = useState<PreviewState>({ bio: "", links: {} });
  const playing = useRef(false);
  useEffect(() => {
    let active = true;
    setState({ bio, links: {} });
    const ids = profileLinkIds(parts).filter(id => !prepared.has(id));
    // Deduplicate and limit simultaneous requests, not the number of links.
    const resolve = async (id: string) => {
      try {
        const share = await api.getShare(id);
        if (!active) return;
        if (share.id !== id || (share.type === "profile" && !share.profile)) throw new Error("Invalid preview");
        setState(previous => previous.bio === bio
          ? { bio, links: { ...previous.links, [id]: share } }
          : previous);
      } catch {
        if (active) setState(previous => previous.bio === bio
          ? { bio, links: { ...previous.links, [id]: null } } : previous);
      }
    };
    void (async () => {
      for (let i = 0; active && i < ids.length; i += 4) {
        await Promise.all(ids.slice(i, i + 4).map(resolve));
      }
    })();
    return () => { active = false; };
  }, [bio, parts, prepared]);

  const play = async (share: Preview) => {
    if (playing.current) return;
    playing.current = true;
    try {
      const track = toClientTrack(await api.getTrack(share.entityId));
      await playerEngine.playTrack(track, [track], track.artists, track.coverUrl);
    } catch { showToast(t("sharing.open_failed"), "error"); }
    finally { playing.current = false; }
  };

  return <span className="lane-profile-bio-content">{parts.map((part, index) => {
    if (part.type === "text") return <span key={index}>{part.text}</span>;
    const share = prepared.get(part.id) ?? (state.bio === bio ? state.links[part.id] : undefined);
    // Do not flash a long URL before the preview request completes.
    if (share === undefined) return <span key={index} className="lane-bio-account lane-bio-pending" aria-label={t("common.loading")}><span className="lane-bio-placeholder-art" /><span className="lane-bio-placeholder-name" /></span>;
    if (share === null) return editable
      ? <span key={index} className="lane-bio-link">{part.url}</span>
      : <a key={index} className="lane-bio-link" href={part.url} target="_blank" rel="noopener noreferrer">{part.url}</a>;
    const profile = share.profile;
    const name = profile
      ? profile.displayName?.trim() || profile.username?.trim() || "Lane"
      : share.snapshot?.title?.trim() || "Lane";
    const title = profile?.username ? `@${profile.username}` : [name, share.snapshot?.subtitle].filter(Boolean).join(" — ");
    const cover = share.snapshot?.coverUrl || share.snapshot?.artistAvatarUrl;
    const content = <>
      {profile ? <UserAvatar user={profile} size={22} className="lane-bio-account-avatar" />
        : cover ? <img src={cover} alt="" className="lane-bio-track-art" />
        : <span aria-hidden="true" className="lane-bio-track-art">♪</span>}
      <span className="lane-bio-account-name">{name}</span>
    </>;
    if (editable) return <span key={index} className="lane-bio-account" title={title}>{content}</span>;
    if (share.type === "track") return <button key={index} type="button" className="lane-bio-account" title={title} aria-label={`${t("common.play")}: ${name}`} onClick={() => void play(share)}>{content}</button>;
    const href = share.type === "profile" ? `/user?share=${encodeURIComponent(part.id)}`
      : share.type === "artist" ? artistHref(share.entityId, name)
      : `/collection?type=${share.type}&id=${encodeURIComponent(share.entityId)}`;
    return <Link key={index} to={href} className="lane-bio-account" title={title}>{content}</Link>;
  })}</span>;
}
