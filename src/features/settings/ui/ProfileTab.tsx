import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { AddLine, ExitLine, Share2Line } from "@mingcute/react";
import { useAuthStore } from "@/features/auth";
import { useTranslation } from "@/languages";
import ToggleSwitch from "@/shared/ui/ToggleSwitch";
import UserAvatar from "@/shared/ui/UserAvatar";
import { shareEntity } from "@/shared/utils/share";
import { showToast } from "@/shared/ui/Toast";
import { resolveApiErrorMessage } from "@/shared/api/api";
import { api } from "@/shared/api";
import AvatarEditor from "./AvatarEditor";
import ProfileMusic from "./ProfileMusic";
import ProfileStats from "./ProfileStats";
import { followerCount } from "../../../../sharing/profile-followers.mjs";
import ProfileBio, { hasProfileBioLinks } from "./ProfileBio";
import ProfileMusicPicker from "./ProfileMusicPicker";
import FollowListDialog, { type FollowListKind } from "./FollowListDialog";
import ImageCropDialog from "./ImageCropDialog";
import { loadCropSource, type CropSource } from "./imageCrop";
import { emptyProfile, profileOwner, profileRequest, type ProfileCustomization } from "../store/profileCustomization";
import { readProfileCache, writeProfileCache, type ProfileStatsSnapshot } from "../store/profileCache";
import "./profile.css";

type ProfileField = "displayName" | "username" | "bio";
const BIO_MAX_LENGTH = 500;

export default function ProfileTab() {
  const user = useAuthStore(state => state.user);
  const owner = user ? profileOwner(user.id) : null;
  // Remount all drafts and pending requests when the signed-in account changes.
  return <ProfileContent key={`${owner}:${user?.id}`} owner={owner} />;
}

function ProfileContent({ owner }: { owner: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore(state => state.user);
  const [loadedProfile, setProfile] = useState(() => readProfileCache(owner, "customization"));
  const profile = loadedProfile ?? emptyProfile;
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [stats, setStats] = useState(() => readProfileCache(owner, "stats"));
  const [statsFailed, setStatsFailed] = useState(false);
  const [statsReload, setStatsReload] = useState(0);
  const [editor, setEditor] = useState<{ field: ProfileField; value: string; error?: string } | null>(null);
  const editorErrorId = useId();
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const [sharing, setSharing] = useState(false);
  const [followList, setFollowList] = useState<FollowListKind | null>(null);
  const [error, setError] = useState("");
  const bannerInput = useRef<HTMLInputElement>(null);
  const [bannerSource, setBannerSource] = useState<CropSource | null>(null);
  const [musicPicker, setMusicPicker] = useState(false);
  const active = useRef(true);
  const displayName = user?.displayName || user?.username || user?.email?.split("@")[0] || "Oryva";

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => () => { if (bannerSource) URL.revokeObjectURL(bannerSource.url); }, [bannerSource]);

  useEffect(() => {
    if (!owner) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true); setLoadFailed(false);
    profileRequest(owner, undefined, controller.signal).then(result => {
      if (controller.signal.aborted || profileOwner() !== owner) return;
      writeProfileCache(owner, "customization", result);
      setProfile(result);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [owner, reload]);

  useEffect(() => {
    if (!owner || !user?.id) return;
    let current = true;
    setStatsFailed(false);
    void Promise.all([
      api.getUserProfile(user.id),
      api.getUserFollowers(user.id).catch(() => null),
      api.getUserFollowing(user.id).catch(() => null),
    ]).then(([result, followers, following]) => {
      if (!current || profileOwner() !== owner) return;
      const { followersCount, followingCount, listenedDurationMs, likedTracksCount } = result;
      const snapshot: ProfileStatsSnapshot = {
        followersCount: followerCount(followers, followersCount),
        followingCount: followerCount(following, followingCount),
        listenedDurationMs,
        likedTracksCount,
      };
      writeProfileCache(owner, "stats", snapshot);
      setStats(snapshot);
    }).catch(() => {
      if (current) setStatsFailed(true);
    });
    return () => { current = false; };
  }, [owner, user?.id, statsReload]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "hidden") setStatsReload(value => value + 1);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const saveField = async () => {
    if (!editor || !user || busy || mutation.current) return;
    const { field } = editor;
    const value = editor.value.trim();
    const normalized = field === "username" ? value.replace(/^@/, "") : value;
    if (normalized === (user[field] ?? "")) {
      setEditor(null);
      return;
    }
    if (field === "bio" && normalized.length > BIO_MAX_LENGTH) {
      setEditor({ ...editor, error: t("settings.profile.save_failed") });
      return;
    }
    if (field === "username" && !/^[a-z0-9_]{3,30}$/.test(normalized)) {
      setEditor({ ...editor, error: t("settings.profile.username_hint") });
      return;
    }
    mutation.current = true;
    setBusy(true);
    setEditor({ field, value: editor.value });
    try {
      const patch = field === "username" ? { username: normalized } : { [field]: normalized || null };
      await useAuthStore.getState().updateProfile(patch);
      setEditor(null);
    } catch (cause) {
      setEditor({ ...editor, error: resolveApiErrorMessage(cause, t, "settings.profile.save_failed") });
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };
  const cancelEdit = () => {
    if (!mutation.current) setEditor(null);
  };
  const editKeys = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelEdit();
    } else if (event.key === "Enter" && editor?.field !== "bio") {
      event.preventDefault();
      void saveField();
    }
  };
  const startEdit = (field: ProfileField) => {
    if (user && !editor && !busy && !mutation.current) setEditor({ field, value: user[field] ?? "" });
  };
  const renderField = (field: ProfileField, label: string, displayed: ReactNode) => {
    if (editor?.field !== field) {
      return <button type="button" className="lane-profile-inline-trigger" aria-label={label}
        disabled={!user || busy}
        onClick={() => startEdit(field)}>{displayed}</button>;
    }
    const inputProps = {
      autoFocus: true,
      readOnly: busy,
      value: editor.value,
      "aria-label": label,
      "aria-invalid": Boolean(editor.error),
      "aria-describedby": editor.error ? editorErrorId : undefined,
      className: "lane-inline-editing",
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setEditor({ field, value: event.target.value });
      },
      onKeyDown: editKeys,
    };
    return <span className="lane-profile-inline-editor" onBlur={() => void saveField()}>
      {field === "bio" ? <>
        <textarea {...inputProps} rows={3} maxLength={BIO_MAX_LENGTH} enterKeyHint="enter" />
        <span className="lane-profile-bio-counter">{editor.value.length} / {BIO_MAX_LENGTH}</span>
      </> : <input {...inputProps} type="text" />}
      {editor.error && <span id={editorErrorId} role="alert" className="lane-profile-error">{editor.error}</span>}
    </span>;
  };
  const savePrivacy = async (next: boolean) => {
    if (!user || busy || mutation.current) return;
    mutation.current = true; setBusy(true); setError("");
    try {
      await useAuthStore.getState().updateProfile({ isPublic: next });
    } catch { setError(t("settings.profile.save_failed")); }
    finally { mutation.current = false; setBusy(false); }
  };

  const saveCustomization = async (patch: Partial<ProfileCustomization>) => {
    if (!owner || mutation.current || loading || loadFailed) throw new Error("Profile unavailable");
    mutation.current = true; setBusy(true); setError("");
    try {
      const next = await profileRequest(owner, patch);
      if (profileOwner() === owner) {
        writeProfileCache(owner, "customization", next);
        if (active.current) setProfile(next);
      }
    }
    catch (cause) { setError(t("settings.profile.save_failed")); throw cause; }
    finally { mutation.current = false; setBusy(false); }
  };

  const uploadBanner = async (file?: File) => {
    if (!file || busy || !owner || loading || loadFailed) return;
    if (!file.type.startsWith("image/") || file.size > 20 * 1024 * 1024) { setError(t("settings.profile.avatar_invalid")); return; }
    // Banner storage has a smaller limit than avatar uploads.
    if (file.type === "image/gif" && file.size > 500 * 1024) { setError(`${t("settings.profile.upload_banner_hint")} (GIF ≤ 500 KB)`); return; }
    setBusy(true); setError("");
    try {
      const next = await loadCropSource(file);
      if (active.current) setBannerSource(next);
      else URL.revokeObjectURL(next.url);
    } catch { if (active.current) setError(t("settings.profile.avatar_invalid")); }
    finally { if (active.current) setBusy(false); }
  };

  const unavailable = busy || loading || loadFailed || !user;
  const shareProfile = async () => {
    if (!user?.isPublic || !owner || sharing) return;
    setSharing(true);
    try {
      const result = await shareEntity("profile", owner, { title: displayName });
      if (result === "copied") showToast(t("sharing.copied"), "checkmark");
    } catch (cause) { showToast(resolveApiErrorMessage(cause, t, "sharing.failed"), "error"); }
    finally { if (active.current) setSharing(false); }
  };

  return <div className="lane-profile">
    <input ref={bannerInput} type="file" accept="image/*" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void uploadBanner(file); }} />
    <section className="lane-profile-card" data-profile-loading={loading && !loadedProfile ? "" : undefined}>
      <button type="button" className={`lane-profile-banner lane-profile-banner-upload ${profile.banner ? "has-image" : ""}`} style={profile.banner ? { backgroundImage: `url(${profile.banner})` } : undefined} disabled={unavailable} aria-label={t("settings.profile.upload_banner_hint")} onClick={() => bannerInput.current?.click()}>
        <span className="lane-profile-upload-hint"><AddLine size={22} />{t("settings.profile.upload_banner_hint")}</span>
      </button>
      <div className="lane-profile-card-body">
        <div className="lane-profile-identity">
          <div className="lane-profile-avatar-wrap">
            <AvatarEditor disabled={busy} trigger={<><UserAvatar user={user} size={96} className="lane-profile-avatar" /><span className="lane-profile-upload-hint"><AddLine size={22} /><span>{t("settings.profile.upload_avatar_hint")}</span></span></>} />
            {user?.isPublic && <button type="button" className="lane-profile-share-avatar" disabled={busy || sharing} onClick={() => void shareProfile()} aria-label={t("common.share")}><Share2Line size={17} /></button>}
          </div>
          <div className="lane-profile-account">
            <h2>{renderField("displayName", t("settings.profile.display_name_label"), displayName)}</h2>
            <p>{renderField("username", t("settings.profile.username_label"), user?.username ? `@${user.username}` : user?.email)}</p>
          </div>
        </div>
        {user?.bio && hasProfileBioLinks(user.bio) && editor?.field !== "bio" ?
          <div className="lane-profile-bio has-bio lane-profile-bio-editable" role="group" tabIndex={0} aria-label={t("settings.profile.bio_label")}
            onClick={event => {
              // Links and play buttons must keep their native navigation/actions.
              if (!(event.target instanceof Element) || !event.target.closest("a, button")) startEdit("bio");
            }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
              event.preventDefault(); startEdit("bio");
            }}>
            <ProfileBio bio={user.bio} />
          </div>
          : <p className={`lane-profile-bio ${user?.bio ? "has-bio" : ""}`}>
            {renderField("bio", t("settings.profile.bio_label"), user?.bio || t("settings.profile.bio_placeholder"))}
          </p>}
        {user && <ProfileStats followersCount={stats?.followersCount}
          listenedDurationMs={stats?.listenedDurationMs} likedTracksCount={stats?.likedTracksCount}
          showFollowing followingCount={stats?.followingCount}
          onOpenFollowers={() => setFollowList("followers")} onOpenFollowing={() => setFollowList("following")} />}
        {statsFailed && <div role="alert" className="lane-profile-note">{t("settings.profile.load_failed")} <button type="button" className="lane-profile-button" onClick={() => setStatsReload(value => value + 1)}>{t("settings.profile.retry")}</button></div>}
        {user && !user.isPublic && <p className="lane-profile-note">{t("settings.profile.public_profile.description")}</p>}
      </div>
    </section>
    {loading && !loadedProfile && <p role="status" className="lane-profile-note">{t("settings.profile.loading")}</p>}
    {loadFailed && <div role="alert" className="lane-profile-note">{t("settings.profile.load_failed")} <button className="lane-profile-button" onClick={() => setReload(value => value + 1)}>{t("settings.profile.retry")}</button></div>}
    {error && <p role="alert" className="lane-profile-error">{error}</p>}
    {user && <div className="lane-profile-privacy"><div><strong>{t("settings.profile.public_profile.title")}</strong><p>{t("settings.profile.public_profile.description")}</p></div><ToggleSwitch checked={!!user.isPublic} onChange={savePrivacy} disabled={busy} ariaLabel={t("settings.profile.public_profile.title")} /></div>}
    {user && <ProfileMusic artist={profile.artist} tracks={profile.tracks} disabled={unavailable} onChoose={() => setMusicPicker(true)} onRemoveArtist={() => saveCustomization({ artist: null, tracks: [] })} onRemoveTrack={() => saveCustomization({ tracks: [], artist: null })} />}
    {user && <button className="lane-profile-signout" disabled={busy} onClick={async () => { setBusy(true); try { await useAuthStore.getState().logout(); navigate("/", { replace: true }); } catch { setError(t("settings.profile.save_failed")); } finally { setBusy(false); } }}><ExitLine size={18} />{t("settings.profile.sign_out")}</button>}
    {bannerSource && <ImageCropDialog key={bannerSource.url} source={bannerSource} kind="banner" onClose={() => setBannerSource(null)} onSave={banner => saveCustomization({ banner })} />}
    {musicPicker && <ProfileMusicPicker trackIds={profile.tracks.map(track => track.id)} onClose={() => setMusicPicker(false)}
      onArtist={artist => {
        if (profile.artist || profile.tracks.length) return Promise.reject(new Error("Favorite already selected"));
        return saveCustomization({ artist, tracks: [] });
      }}
      onTrack={track => {
        if (profile.artist || profile.tracks.length) return Promise.reject(new Error("Favorite already selected"));
        return saveCustomization({ tracks: [track], artist: null });
       }} />}
    {user && owner && followList && <FollowListDialog userId={user.id} backend={owner.split(":")[0]} kind={followList} open onClose={() => setFollowList(null)} />}

  </div>;
}
