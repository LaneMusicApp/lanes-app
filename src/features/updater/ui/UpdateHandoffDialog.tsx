import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/languages";
import portraitMedia from "../assets/update-portrait-media.mp4";
import landscapeMedia from "../assets/update-media.mp4";
import portraitPoster from "../assets/update-portrait-poster.webp";
import landscapePoster from "../assets/update-poster.webp";
import "./updateHandoffDialog.css";

type HandoffStage = "playing" | "ready" | "launching";

export default function UpdateHandoffDialog({
  stage, onFinish, onLaunch, message, onCancel,
}: { stage: HandoffStage; onFinish: () => void; onLaunch: () => void; message?: string | null; onCancel?: () => void }) {
  const { t } = useTranslation();
  const launch = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [portrait] = useState(() => window.matchMedia("(orientation: portrait)").matches);
  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => {
    if (stage !== "playing") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finish.current();
      return;
    }
    const media = video.current;
    if (!media) return;
    let active = true;
    void media.play().catch(() => {
      if (!active) return;
      media.muted = true;
      return media.play().catch(() => { if (active) finish.current(); });
    });
    return () => { active = false; };
  }, [stage]);
  useEffect(() => {
    if (stage === "ready") launch.current?.focus({ preventScroll: true });
  }, [stage]);
  useEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    const previous = root.inert;
    root.inert = true;
    return () => { root.inert = previous; };
  }, []);
  return createPortal(
    <div className="lane-update-handoff" role="dialog" aria-modal="true" aria-label={t("updater.handoff_launch")}>
      <div className={"lane-update-handoff__frame" + (portrait ? " lane-update-handoff__frame--portrait" : "")}>
        {stage === "playing" ? <video ref={video} src={portrait ? portraitMedia : landscapeMedia} autoPlay playsInline preload="auto" disablePictureInPicture
          onEnded={onFinish} onError={onFinish} className="lane-update-handoff__media" />
        : <img src={portrait ? portraitPoster : landscapePoster} alt="Oryva — Rust" className="lane-update-handoff__media" draggable={false} />}
        {stage !== "playing" && (
          <button ref={launch} type="button" className="lane-update-handoff__launch" disabled={stage === "launching"} onClick={onLaunch}>
            {t(stage === "launching" ? "updater.handoff_launching" : "updater.handoff_launch")}
          </button>
        )}
        {stage === "ready" && message && (
          <div className="lane-update-handoff__notice" role="status">
            <p>{t(message === "permission" ? "updater.handoff_permission" : message === "installer" ? "updater.handoff_installer" : "updater.error_title")}</p>
            {onCancel && <button type="button" onClick={onCancel}>{t("common.cancel")}</button>}
          </div>
        )}
      </div>
    </div>, document.body,
  );
}
