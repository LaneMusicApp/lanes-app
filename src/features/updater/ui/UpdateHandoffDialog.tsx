import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/languages";
import transitionUrl from "../assets/update-media.mp4?url";
import finalUrl from "../assets/update-poster.webp?url";
import portraitTransitionUrl from "../assets/update-portrait-media.mp4?url";
import portraitFinalUrl from "../assets/update-portrait-poster.webp?url";
import "./updateHandoffDialog.css";

type HandoffStage = "playing" | "ready" | "launching";

export default function UpdateHandoffDialog({
  stage, onFinish, onLaunch, message, onCancel,
}: { stage: HandoffStage; onFinish: () => void; onLaunch: () => void; message?: string | null; onCancel?: () => void }) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const [portrait, setPortrait] = useState(() => window.matchMedia("(orientation: portrait)").matches);
  useEffect(() => {
    const media = window.matchMedia("(orientation: portrait)");
    const change = () => setPortrait(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);

  useEffect(() => {
    if (stage === "playing") {
      const player = video.current;
      if (player) void player.play().catch(() => {
        player.muted = true;
        return player.play().catch(onFinish);
      });
    } else if (stage === "ready") {
      launch.current?.focus({ preventScroll: true });
    }
  }, [stage, onFinish, portrait]);

  // Keep interaction inside the dialog.
  useEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    const previous = root.inert;
    root.inert = true;
    return () => { root.inert = previous; };
  }, []);

  return createPortal(
    <div className="lane-update-handoff" role="dialog" aria-modal="true"
      aria-label={t("updater.handoff_launch")}>
      <div className={"lane-update-handoff__frame" + (portrait ? " lane-update-handoff__frame--portrait" : "")}>
        {stage === "playing" ? (
          <video ref={video} src={portrait ? portraitTransitionUrl : transitionUrl} autoPlay playsInline preload="auto"
            onEnded={onFinish} onError={onFinish} className="lane-update-handoff__media" />
        ) : (
          <img src={portrait ? portraitFinalUrl : finalUrl} alt={t("updater.downloaded_title")} className="lane-update-handoff__media" draggable={false} />
        )}
        {stage !== "playing" && (
          <button ref={launch} type="button" className="lane-update-handoff__launch"
            disabled={stage === "launching"} onClick={onLaunch}>
            {stage === "launching" ? t("updater.handoff_launching") : t("updater.handoff_launch")}
          </button>
        )}
        {stage === "ready" && message && (
          <div className="lane-update-handoff__notice" role="status">
            <p>{t(message === "permission" ? "updater.handoff_permission" :
              message === "installer" ? "updater.handoff_installer" : "updater.error_title")}</p>
            {onCancel && <button type="button" onClick={onCancel}>{t("common.cancel")}</button>}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
