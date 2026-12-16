import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeftLine, Share2Line } from "@mingcute/react";
import { api } from "@/shared/api";
import { ApiError, resolveApiErrorMessage } from "@/shared/api/api";
import type { UserProfile } from "@/shared/contracts/users";
import { useAuthStore } from "@/features/auth";
import type { SharedEntity } from "@/shared/contracts/sharing";
import { useTranslation } from "@/languages";
import UserAvatar from "@/shared/ui/UserAvatar";
import ProfileMusic from "./ProfileMusic";
import ProfileMusicPicker from "./ProfileMusicPicker";
import ProfileStats from "./ProfileStats";
import { followerCount } from "../../../../sharing/profile-followers.mjs";
import ProfileBio from "./ProfileBio";
import { profileOwner, profileRequest, type ProfileCustomization } from "../store/profileCustomization";
import { showToast } from "@/shared/ui/Toast";
import { shareEntity, shareProfileLink } from "@/shared/utils/share";
import "./profile.css";
import { getTrackCommentProfile } from "@/features/player/ui/TrackComments";

export default function PublicProfilePage() {
  const [params] = useSearchParams();
  const id = params.get("share") || "";
  const username = params.get("username") || "";
  const backend = params.get("backend") === "hyprr" ? "hyprr" : "liner";
  const commentTrack = params.get("commentTrack") || "";
  const commentId = Number(params.get("comment"));
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore(state => state.user);
  const viewerOwner = profileOwner();
  const [share, setShare] = useState<SharedEntity | null>(null);
  const [failed, setFailed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [retry, setRetry] = useState(0);
  const [social, setSocial] = useState<UserProfile | null>(null);
  const [socialFailed, setSocialFailed] = useState(false);
  const [following, setFollowing] = useState(false);
  const [editingMusic, setEditingMusic] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [savingMusic, setSavingMusic] = useState(false);
  const mutation = useRef(false);
  const followMutation = useRef(false);
  const active = useRef(true);
  const currentTarget = useRef<string | null>(null);
  const socialRevision = useRef(0);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const readSocial = async (target: string): Promise<UserProfile> => {
    const [details, followers] = await Promise.all([api.getUserProfile(target), api.getUserFollowers(target).catch(() => null)]);
    return { ...details, followersCount: followerCount(followers, details.followersCount) };
  };
  const backendOf = (result: SharedEntity): "liner" | "hyprr" => {
    const backend = result.profile?.authBackend || result.entityId?.split(":")[0];
    return backend === "hyprr" ? "hyprr" : "liner";
  };

  useEffect(() => {
    let active = true;
    const revision = ++socialRevision.current;
    setShare(null); setFailed(false); setUnavailable(false);
    setSocial(null); setSocialFailed(false); setEditingMusic(false);
    const controller = new AbortController();
    if (commentTrack ? !viewerOwner : !username && !/^[A-Za-z0-9_-]{22}$/.test(id)) { setFailed(true); return; }
    const lookup = commentTrack && viewerOwner ? getTrackCommentProfile(commentTrack, commentId, viewerOwner, controller.signal)
      : username ? api.getPublicProfileByUsername(username, backend, true, true) : api.getShare(id, true);
    void lookup.then(async result => {
      if (result.type !== "profile" || !result.profile) throw new Error("Profile unavailable");
      if (active) setShare(result);
      // A token is only sent to the account service where this viewer signed in.
      if (!viewerOwner || viewerOwner.split(":")[0] !== backendOf(result)) return;
      try {
        const details = await readSocial(result.profile.id);
        if (active && revision === socialRevision.current && details.id === result.profile.id) {
          if (viewerOwner !== `${backendOf(result)}:${details.id}` && (details.isPublic === false || details.privacy?.isPublic === false)) {
            setShare(null); setUnavailable(true); setFailed(true);
            return;
          }
          setSocial(details);
        }
      } catch { if (active) setSocialFailed(true); }
    }).catch(cause => {
      if (!active) return;
      setUnavailable(!!cause && typeof cause === "object" && "status" in cause && [401, 403, 404].includes(cause.status));
      setFailed(true);
    });
    return () => { active = false; controller.abort(); };
  }, [id, username, backend, commentTrack, commentId, retry, viewerOwner]);

  const profile = share?.profile;
  const targetOwner = profile && share ? `${backendOf(share)}:${profile.id}` : null;
  currentTarget.current = targetOwner;
  const own = !!user && viewerOwner === targetOwner;
  const sameBackend = !!viewerOwner && !!share && viewerOwner.split(":")[0] === backendOf(share);
  const saveMusic = async (patch: Partial<ProfileCustomization>) => {
    if (!own || !targetOwner || profileOwner() !== targetOwner || mutation.current) throw new Error("Profile unavailable");
    mutation.current = true; setSavingMusic(true);
    try {
      const next = await profileRequest(targetOwner, patch);
      if (active.current && currentTarget.current === targetOwner) setShare(previous => previous?.profile ? { ...previous, profile: { ...previous.profile, artist: next.artist, tracks: next.tracks } } : previous);
    } finally { mutation.current = false; if (active.current) setSavingMusic(false); }
  };
  const shareProfile = async () => {
    if (!profile || !targetOwner || sharing) return;
    setSharing(true);
    try {
      const title = profile.displayName || profile.username || "Oryva";
      const result = share?.id === id && !username && !commentTrack
        ? await shareProfileLink(id, title)
        : await shareEntity("profile", targetOwner, { title });
      if (result === "copied") showToast(t("sharing.copied"), "checkmark");
    } catch (cause) { showToast(resolveApiErrorMessage(cause, t, "sharing.failed"), "error"); }
    finally { if (active.current) setSharing(false); }
  };
  const toggleFollow = async () => {
    if (!profile || own || !sameBackend || !social || followMutation.current) return;
    followMutation.current = true; setFollowing(true);
    const revision = ++socialRevision.current;
    const previous = !!social.isFollowing;
    const desired = !previous;
    const before = social;
    const account = viewerOwner;
    const stillCurrent = () => active.current && profileOwner() === account
      && currentTarget.current === targetOwner && revision === socialRevision.current;
    setSocial({ ...social, isFollowing: desired, followersCount: Math.max(0, social.followersCount + (desired ? 1 : -1)) });
    try {
      const write = (identifier: string) => previous ? api.unfollowUser(identifier) : api.followUser(identifier);
      const receipt = await write(profile.id).catch(async error => {
        // Older account services can resolve handles but not UUIDs on the
        // follow route. Only retry a definite not-found, never a failed write
        // that may have reached the database.
        if (!stillCurrent() || !(error instanceof ApiError) || error.status !== 404 ||
          !profile.username || profile.username === profile.id) throw error;
        const target = await api.getUserProfile(profile.username).catch(() => null);
        if (!stillCurrent() || target?.id !== profile.id) throw error;
        return write(profile.username);
      });
      if (!stillCurrent()) return;
      if (receipt?.isFollowing === desired && Number.isFinite(receipt.followersCount)) {
        // The receipt confirms the relationship. Prefer the visible list count
        // only if its membership also reflects the completed write.
        const followers = await api.getUserFollowers(profile.id).catch(() => null);
        if (!stillCurrent()) return;
        const listMatchesWrite = Array.isArray(followers) && followers.some(item => item.id === user?.id) === desired;
        setSocial(current => current ? { ...current, ...receipt,
          followersCount: listMatchesWrite ? followerCount(followers, current.followersCount) : current.followersCount } : current);
        return;
      }
      const next = await readSocial(profile.id).catch(() => null);
      if (!stillCurrent()) return;
      if (next?.id === profile.id && next.isFollowing === desired) setSocial(next);
      // A successful write can return a cached relationship snapshot (or no
      // body on a legacy worker). An older read must not roll back the write.
    } catch (error) {
      if (!stillCurrent()) return;
      // A failed response does not mean the write failed: the service can
      // commit the change before the response is lost or fails to serialize.
      const confirmed = await readSocial(profile.id).catch(() => null);
      if (stillCurrent()) {
        if (confirmed?.id === profile.id && confirmed.isFollowing === desired) {
          setSocial(confirmed);
        } else {
          setSocial(confirmed?.id === profile.id && confirmed.isFollowing === previous ? confirmed : before);
          const message = resolveApiErrorMessage(error, t, "settings.profile.follow_failed");
          if (error instanceof ApiError && error.requestId) showToast(message, "error", { requestId: error.requestId });
          else showToast(message, "error");
        }
      }
    }
    finally { followMutation.current = false; if (active.current) setFollowing(false); }
  };
  return <div className="lane-profile lane-public-profile" data-profile-ready={profile && !failed ? "" : undefined}>
    <button type="button" className="lane-public-profile-back" aria-label={t("common.back")} onClick={() => navigate(-1)}><ArrowLeftLine size={19} /></button>
    {failed ? <div role="alert" className="lane-profile-note">{t(unavailable ? "settings.profile.unavailable" : "sharing.open_failed")} <button className="lane-profile-button" onClick={() => setRetry(value => value + 1)}>{t("settings.profile.retry")}</button></div>
      : !profile ? <p role="status" className="lane-profile-note">{t("settings.profile.loading")}</p>
      : <><section className="lane-profile-card">
        <div className="lane-profile-banner" style={profile.banner ? { backgroundImage: `url(${profile.banner})` } : undefined} />
        <div className="lane-profile-card-body">
           <div className="lane-profile-identity">
             <div className="lane-profile-avatar-wrap">
               <UserAvatar user={{ avatarUrl: profile.avatarUrl, displayName: profile.displayName, username: profile.username }} size={96} className="lane-profile-avatar" />
               <button type="button" className="lane-profile-share-avatar" disabled={sharing} onClick={() => void shareProfile()} aria-label={t("common.share")}><Share2Line size={17} /></button>
             </div>
             <div><h2>{profile.displayName || profile.username || "Oryva"}</h2>{profile.username && <p>@{profile.username}</p>}</div>
           </div>
          {profile.bio && <div className="lane-profile-bio has-bio"><ProfileBio key={targetOwner} bio={profile.bio} initialPreviews={share?.bioPreviews} /></div>}
           <ProfileStats followersCount={social?.followersCount ?? profile.followersCount}
             listenedDurationMs={social?.listenedDurationMs === undefined ? profile.listenedDurationMs : social.listenedDurationMs}
             likedTracksCount={social?.likedTracksCount === undefined ? profile.likedTracksCount : social.likedTracksCount} />
           <div className="lane-profile-actions lane-public-profile-actions">
             {!own && <button type="button" className="lane-profile-button is-primary" disabled={following || !social || !sameBackend} onClick={() => void toggleFollow()}>{t(social?.isFollowing ? "settings.profile.unfollow" : "settings.profile.follow")}</button>}
           </div>
          {!own && !sameBackend && <p className="lane-profile-note">{t("settings.profile.follow_other_service")}</p>}
          {socialFailed && <p role="alert" className="lane-profile-note">{t("settings.profile.follow_failed")} <button type="button" className="lane-profile-button" onClick={() => setRetry(value => value + 1)}>{t("settings.profile.retry")}</button></p>}
        </div>
      </section><ProfileMusic artist={profile.artist || null} tracks={profile.tracks || []} showEmpty disabled={savingMusic}
        onChoose={own ? () => setEditingMusic(true) : undefined}
        onRemoveArtist={own ? () => saveMusic({ artist: null, tracks: [] }) : undefined}
        onRemoveTrack={own ? () => saveMusic({ artist: null, tracks: [] }) : undefined} />
        {own && editingMusic && <ProfileMusicPicker trackIds={profile.tracks?.map(track => track.id) || []} onClose={() => setEditingMusic(false)}
          onTrack={track => {
            if (profile.artist || profile.tracks?.length) return Promise.reject(new Error("Favorite already selected"));
            return saveMusic({ tracks: [track], artist: null });
          }}
          onArtist={artist => {
            if (profile.artist || profile.tracks?.length) return Promise.reject(new Error("Favorite already selected"));
            return saveMusic({ artist, tracks: [] });
          }} />}
       </>}
  </div>;
}
