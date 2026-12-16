import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/languages";
import logo from "@/assets/logo.svg";
import "./updateHandoffDialog.css";

type HandoffStage = "playing" | "ready" | "launching";

export default function UpdateHandoffDialog({
  stage, onFinish, onLaunch, message, onCancel,
}: { stage: HandoffStage; onFinish: () => void; onLaunch: () => void; message?: string | null; onCancel?: () => void }) {
  const { t } = useTranslation();
  const launch = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (stage === "ready") launch.current?.focus({ preventScroll: true });
  }, [stage]);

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
      <div className="lane-update-handoff__frame">
        <div className={"oryva-handoff-art" + (stage === "playing" ? " oryva-handoff-art--playing" : "")}
          onAnimationEnd={event => {
            if (stage === "playing" && event.animationName === "oryva-handoff-complete") onFinish();
          }}>
          <div className="oryva-handoff-threads" aria-hidden="true">
            {Array.from({ length: 8 }, (_, i) => <span key={i} style={{ "--i": i } as React.CSSProperties} />)}
          </div>
          <div className="oryva-handoff-brand">
            <img src={logo} alt="" draggable={false} />
            <strong>Oryva</strong>
            <span>Rust</span>
          </div>
        </div>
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
