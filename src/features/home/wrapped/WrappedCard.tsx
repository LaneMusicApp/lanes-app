import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "@/features/auth/store/authStore";
import { useTranslation } from "@/languages";
import { prepareWrapped, readWrapped, wrappedOwner, wrappedReleased, WRAPPED_RELEASE_AT } from "./wrapped2026";
export default function WrappedCard() {
  const userId = useAuthStore(s => s.user?.id);
  const { t } = useTranslation();
  const owner = wrappedOwner();
  const [ready, setReady] = useState<{ owner: string; image: string } | null>(null);
  const [released, setReleased] = useState(wrappedReleased);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let active = true;
    setOpen(false);
    setReady(null);
    if (!owner) return;
    const load = () => {
      const cached = readWrapped(owner);
      if (cached) { if (active) setReady({ owner, image: cached }); return; }
      void prepareWrapped(owner).then(image => { if (active && image) setReady({ owner, image }); });
    };
    load();
    const timer = window.setInterval(load, 30 * 60_000);
    window.addEventListener("online", load);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("online", load); };
  }, [owner, userId]);
  useEffect(() => {
    const delay = Math.max(0, WRAPPED_RELEASE_AT - Date.now());
    if (!delay) { setReleased(true); return; }
    const timer = window.setTimeout(() => setReleased(wrappedReleased()), Math.min(delay, 2_147_483_647));
    return () => clearTimeout(timer);
  }, []);
  const image = ready && ready.owner === owner ? ready.image : null;
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open]);
  if (!released || !image) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} className="relative mx-8 mt-4 flex min-h-32 w-[calc(100%-4rem)] flex-col items-start justify-center overflow-hidden rounded-3xl bg-[#080608] p-6 text-left text-white"
      style={{ backgroundImage: "radial-gradient(ellipse at 85% 20%, #8d2926 0%, #211018 42%, #050505 80%)" }}>
      <span className="text-sm font-bold tracking-widest text-white/70">ORYVA</span>
      <strong className="text-3xl font-semibold">Wrapped 2026</strong>
    </button>
    {open && createPortal(
      <div role="dialog" aria-modal="true" aria-label="Oryva Wrapped 2026" className="fixed inset-0 z-[2147483640] grid place-items-center bg-black/90 p-3" onClick={() => setOpen(false)}>
        <button type="button" aria-label={t("common.cancel")} className="absolute right-4 top-4 rounded-full bg-white/10 px-4 py-2 text-white" onClick={() => setOpen(false)}>×</button>
        <img src={image} alt="Oryva Wrapped 2026" className="max-h-[92dvh] max-w-full rounded-xl object-contain" onClick={event => event.stopPropagation()} />
      </div>, document.body)}
  </>;
}
