import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CloseLine, RightLine } from "@mingcute/react";
import { onAndroidBack } from "@/shared/platform/androidBack";
import logo from "@/assets/logo.svg";
import { useAuthStore } from "@/features/auth/store/authStore";
import { useTranslation } from "@/languages";
import { prepareWrapped, readWrapped, renderWrappedDemo, wrappedOwner, wrappedReleased, WRAPPED_RELEASE_AT, WRAPPED_PREVIEW } from "./wrapped2026";
export default function WrappedCard() {
  const userId = useAuthStore(s => s.user?.id);
  const { t, locale } = useTranslation();
  const owner = wrappedOwner();
  const [ready, setReady] = useState<{ owner: string; locale: string; image: string } | null>(null);
  const [demo, setDemo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [released, setReleased] = useState(() => wrappedReleased());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let active = true;
    setOpen(false);
    setReady(null);
    setLoading(false);
    if (!owner) return;
    const load = () => {
      const cached = readWrapped(owner, locale);
      if (cached) { if (active) setReady({ owner, locale, image: cached }); return; }
      setLoading(true);
      void prepareWrapped(owner, locale).then(image => {
        if (active) {
          if (image) setReady({ owner, locale, image });
          setLoading(false);
        }
      });
    };
    load();
    const timer = window.setInterval(load, 30 * 60_000);
    window.addEventListener("online", load);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("online", load); };
  }, [owner, userId, locale]);
  useEffect(() => {
    if (!WRAPPED_PREVIEW) return;
    let active = true;
    setDemo(null);
    void renderWrappedDemo(locale).then(image => { if (active) setDemo(image); });
    return () => { active = false; };
  }, [locale]);
  useEffect(() => {
    if (wrappedReleased()) { setReleased(true); return; }
    const check = () => setReleased(wrappedReleased());
    const timer = window.setInterval(check, 30_000);
    const exact = window.setTimeout(check, Math.min(WRAPPED_RELEASE_AT - Date.now(), 2_147_483_647));
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(timer); clearTimeout(exact); document.removeEventListener("visibilitychange", check); };
  }, []);
  const personalImage = ready && ready.owner === owner && ready.locale === locale ? ready.image : null;
  const image = personalImage || (WRAPPED_PREVIEW ? demo : null);
  const isDemo = !personalImage && !!image && WRAPPED_PREVIEW;
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopImmediatePropagation(); setOpen(false); }
    };
    window.addEventListener("keydown", escape, true);
    const off = onAndroidBack(() => { setOpen(false); return true; });
    return () => { window.removeEventListener("keydown", escape, true); off(); };
  }, [open]);
  if (!released) return null;
  return <>
    <div className="px-8 pt-2">
      <button type="button" onClick={() => setOpen(true)}
        className="oryva-wrapped-banner group relative flex min-h-[94px] w-full items-center gap-3 overflow-hidden rounded-[18px] border-0 bg-[#211325] px-4 py-4 text-left text-white transition-[filter,transform] hover:brightness-110 active:scale-[.985] md:min-h-[108px] md:px-6"
        style={{backgroundImage: "radial-gradient(ellipse at 87% -10%, color-mix(in srgb,var(--wrapped-accent) 72%,#15101b) 0%, color-mix(in srgb,var(--wrapped-accent) 30%,#18101d) 34%, transparent 72%), linear-gradient(110deg,#16121e,#231725 55%,#16101b)"}}>
        <div aria-hidden className="pointer-events-none absolute -right-7 -top-14 size-[210px] rotate-[-28deg] rounded-[50%] border border-white/30 shadow-[0_0_26px_#ffffff20]" />
        <div aria-hidden className="pointer-events-none absolute -right-1 -top-10 size-[170px] rotate-[-28deg] rounded-[50%] border-2 border-white/20" />
        <img src={logo} alt="" className="relative size-10 shrink-0 drop-shadow-[0_0_10px_#ffbdae55] md:size-12" />
        <div className="relative min-w-0 flex-1">
          <div className="text-[11px] font-semibold tracking-[.15em] text-white/75">ORYVA</div>
          <strong className="block text-[22px] leading-tight font-bold tracking-tight md:text-[28px]">Wrapped 2026</strong>
        </div>
        <span className="relative grid size-8 shrink-0 place-items-center rounded-full bg-white/10">
          <RightLine size={21} />
        </span>
      </button>
    </div>
    {open && createPortal(
      <div role="dialog" aria-modal="true" aria-label="Oryva Wrapped 2026"
        className="fixed inset-0 z-[2147483640] flex flex-col overflow-hidden bg-[#0a080e] px-3 text-white"
        style={{paddingTop: "max(12px, var(--lane-safe-top, 0px))", paddingBottom: "max(12px, var(--lane-safe-bottom, 0px))"}}>
        <header className="mx-auto flex w-full max-w-[650px] shrink-0 items-center justify-between gap-3 px-1 pb-3 pt-1">
          <span className="flex items-center gap-2 text-sm font-semibold"><img src={logo} alt="" className="size-6" /> Wrapped 2026</span>
          <button type="button" autoFocus aria-label={t("common.close")}
            className="grid size-10 shrink-0 place-items-center rounded-full border-0 bg-white/10 text-white hover:bg-white/20"
            onClick={() => setOpen(false)}><CloseLine size={23} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none]">
          {image ? <div className="mx-auto flex w-full max-w-[650px] flex-col items-center gap-2 pb-3">
            <img src={image} alt={isDemo ? t("wrapped.demo") : "Oryva Wrapped 2026"} className="block h-auto w-full rounded-[18px]" />
          </div> : <div className="mx-auto mt-12 max-w-sm rounded-2xl bg-[#211018] px-6 py-8 text-center">
            <strong className="block text-2xl">Wrapped 2026</strong>
            <p className="mt-3 text-white/80">{loading ? t("common.loading") : t("wrapped.unavailable")}</p>
          </div>}
        </div>
      </div>, document.body)}
  </>;
}
