import { useState } from "react";
import { LuEllipsis } from "react-icons/lu";
import { ShareForwardLine } from "@mingcute/react";
import Button from "./Button";
import type { ButtonProps } from "./Button";
import { showToast } from "./Toast";
import { useTranslation } from "@/languages";
import { shareEntity } from "@/shared/utils/share";
import type { ShareEntityType, ShareSnapshot } from "@/shared/contracts/sharing";
import DropdownMenu from "./DropdownMenu";
import type { DropdownMenuItem } from "./DropdownMenu";
import { resolveApiErrorMessage } from "@/shared/api/api";
import { resolveArtistAvatar } from "@/features/artist/hooks/artistAvatar";

export default function ShareButton({ type, entityId, snapshot, extraMenuItems = [], className = "", variant = "outline", publishBeforeShare, shareInMenu = false }: {
  type: ShareEntityType; entityId: string; snapshot: ShareSnapshot; extraMenuItems?: DropdownMenuItem[]; className?: string;
  variant?: ButtonProps["variant"];
  publishBeforeShare?: () => Promise<void>;
  shareInMenu?: boolean;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const handleShare = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await publishBeforeShare?.();
      const coverUrl = type === "artist"
        ? (snapshot.coverUrl?.startsWith("https://")
          ? snapshot.coverUrl
          : await resolveArtistAvatar(entityId, snapshot.title) ?? undefined)
        : snapshot.coverUrl;
      const result = await shareEntity(type, entityId, { ...snapshot, coverUrl });
      if (result === "copied") showToast(t("sharing.copied"), "checkmark");
    } catch (error) {
      showToast(resolveApiErrorMessage(error, t, "sharing.failed"), "error");
    } finally { setBusy(false); }
  };
  const buttonClass = `${variant === "outline" ? "lane-frost-control" : ""} shrink-0 !p-0 flex items-center justify-center text-text-secondary hover:text-text-primary ${className}`;
  const menuItems = shareInMenu
    ? [{ id: "share", label: t("common.share"), icon: <ShareForwardLine size={16} />, disabled: busy, onClick: handleShare }, ...extraMenuItems]
    : extraMenuItems;
  return (
    <>
      {!shareInMenu && (
        <Button type="button" variant={variant} size="icon" disabled={busy} onClick={() => void handleShare()} title={t("common.share")}
          aria-label={t("common.share")} className={buttonClass}>
          <ShareForwardLine size={18} />
        </Button>
      )}
      {menuItems.length > 0 && (
        <DropdownMenu
          trigger={<Button variant={variant} size="icon" title={t("common.more")} aria-label={t("common.more")} className={buttonClass}>
            <LuEllipsis size={19} />
          </Button>}
          items={menuItems}
        />
      )}
    </>
  );
}
