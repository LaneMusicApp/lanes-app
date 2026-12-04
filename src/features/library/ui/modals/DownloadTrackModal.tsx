import { useEffect, useRef, useState } from "react";
import { LuFileAudio, LuLoaderCircle, LuMusic, LuX } from "react-icons/lu";
import CoverImage from "@/features/covers/ui/CoverImage";
import { useTranslation } from "@/languages";
import { showToast } from "@/shared/ui";
import Button from "@/shared/ui/Button";
import Dialog from "@/shared/ui/Dialog";
import { useCacheTrackMenuItem } from "../../offline/cacheMenu";
import { useModalStore } from "../../store/modalStore";

export default function DownloadTrackModal() {
  const { t } = useTranslation();
  const track = useModalStore(state => state.downloadTrack);
  const close = useModalStore(state => state.closeDownloadTrack);
  const cacheAction = useCacheTrackMenuItem(track ?? undefined);
  const exportJob = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => () => exportJob.current?.abort(), [track]);

  const dismiss = () => {
    exportJob.current?.abort();
    close();
  };

  const exportMp3 = async () => {
    if (!track || exportJob.current) return;
    const controller = new AbortController();
    exportJob.current = controller;
    setExporting(true);
    try {
      const { downloadTrackMp3 } = await import("../../offline/downloadTrackMp3");
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
      await downloadTrackMp3(track, signal);
      if (!controller.signal.aborted) close();
    } catch {
      if (!controller.signal.aborted) showToast(t("common.download_mp3_failed"), "error");
    } finally {
      exportJob.current = null;
      setExporting(false);
    }
  };

  return (
    <Dialog
      open={!!track}
      onOpenChange={open => { if (!open) dismiss(); }}
      aria-labelledby="download-track-title"
      maxWidth={460}
    >
      <div className="flex min-h-0 flex-col gap-[16px] overflow-y-auto px-[20px] pb-[20px]">
        <div className="flex items-center justify-between gap-[8px]">
          <h3 id="download-track-title" className="m-0 min-w-0 wrap-anywhere text-[18px] font-[600] text-text-primary">
            {t("common.download")}
          </h3>
          <Button size="icon" variant="ghost" className="shrink-0 hover:bg-transparent!" aria-label={t("common.cancel")} onClick={dismiss} autoFocus>
            <LuX size={16} />
          </Button>
        </div>
        <div className="flex items-center gap-[14px]">
          <div className="relative grid size-[88px] shrink-0 place-items-center overflow-hidden rounded-lg bg-bg-panel text-text-tertiary">
            {track?.coverUrl ? (
              <CoverImage src={track.coverUrl} alt="" fill sizes="88px" className="object-cover" />
            ) : (
              <LuMusic size={28} aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p className="m-0 text-[18px] leading-tight font-[600] text-text-primary">{track?.title}</p>
            {track?.artists && (
              <p className="m-0 mt-[4px] text-[14px] leading-snug text-text-tertiary">{track.artists}</p>
            )}
          </div>
        </div>
        <div className="flex gap-[8px] *:h-auto! *:min-h-[36px] *:min-w-0 *:flex-1 *:px-[8px]! [&_svg]:shrink-0">
          {cacheAction && (
            <Button
              variant="secondary"
              disabled={cacheAction.disabled || exporting}
              onClick={() => { void cacheAction.onClick(); close(); }}
            >
              {cacheAction.icon}
              <span className="wrap-anywhere">{cacheAction.label}</span>
            </Button>
          )}
          <Button variant="primary" onClick={exportMp3} disabled={exporting}>
            {exporting ? <LuLoaderCircle size={16} className="animate-spin" /> : <LuFileAudio size={16} />}
            <span className="wrap-anywhere">{t(exporting ? "common.download_mp3_preparing" : "common.download_mp3")}</span>
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
