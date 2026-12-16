import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CloseLine } from "@mingcute/react";
import { api } from "@/shared/api";
import type { UserProfile } from "@/shared/contracts/users";
import { useTranslation } from "@/languages";
import Dialog from "@/shared/ui/Dialog";
import UserAvatar from "@/shared/ui/UserAvatar";

export type FollowListKind = "followers" | "following";

export default function FollowListDialog({
  userId,
  backend,
  kind,
  open,
  onClose,
}: {
  userId: string;
  backend: string;
  kind: FollowListKind;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setUsers([]);
    setLoading(true);
    setFailed(false);
    const request = kind === "followers" ? api.getUserFollowers : api.getUserFollowing;
    void request(userId).then(result => {
      if (active) setUsers(result);
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [backend, kind, open, userId]);

  const title = t(kind === "followers" ? "settings.profile.followers" : "settings.profile.following");
  return <Dialog open={open} onOpenChange={value => { if (!value) onClose(); }}
    aria-labelledby="lane-follow-list-title" maxWidth={420} maxHeight="min(620px, 85dvh)" className="p-0">
    <div className="flex items-center justify-between border-b border-border-primary px-4 py-3">
      <h2 id="lane-follow-list-title" className="m-0 text-[17px] font-semibold text-text-primary">{title}</h2>
      <button type="button" className="grid size-9 place-items-center rounded-lg border-0 bg-transparent text-text-secondary hover:bg-border-alpha-14"
        aria-label={t("common.close")} onClick={onClose}><CloseLine size={20} /></button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {loading ? <p role="status" className="px-3 py-6 text-center text-sm text-text-secondary">{t("common.loading")}</p>
        : failed ? <p role="alert" className="px-3 py-6 text-center text-sm text-text-secondary">{t("common.error_network")}</p>
          : users.length === 0 ? <p className="px-3 py-6 text-center text-sm text-text-secondary">{t("common.no_results")}</p>
            : users.map(person => <button key={person.id} type="button"
              className="flex w-full cursor-pointer items-center gap-3 rounded-xl border-0 bg-transparent p-3 text-left text-text-primary transition-[filter] hover:brightness-110"
              onClick={() => {
                onClose();
                navigate(`/user?${new URLSearchParams({ username: person.username || person.id, backend })}`);
              }}>
              <UserAvatar user={person} size={42} />
              <span className="min-w-0">
                <strong className="block truncate">{person.displayName || person.username || "Oryva"}</strong>
                {person.username && <span className="block truncate text-sm text-text-secondary">@{person.username}</span>}
              </span>
            </button>)}
    </div>
  </Dialog>;
}
