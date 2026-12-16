import { useEffect, useState, useRef, type ReactNode } from "react";
import { useTranslation } from "@/languages";
import { useToast } from "@/shared/ui";
import { playerEngine } from "@/features/player";
import { useUpdaterStore } from "../store/updaterStore";
import { fetchClientPolicy, EMPTY_POLICY, parseClientPolicy, POLICY_POLL_MS, requiredUpdate, stableVersionCompare, updateChannel } from "../store/clientPolicy";
import { findNativeRelease, RELEASE_PAGE } from "../store/nativeRelease";
import UpdateToastBridge from "./UpdateToastBridge";
import logo from "@/assets/logo.svg";

const CACHE_KEY = "oryva.client-policy.v1";
function cachedPolicy() {
  try { return parseClientPolicy(JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null")) ?? EMPTY_POLICY; }
  catch { return EMPTY_POLICY; }
}

export default function ClientPolicyGate({ children }: { children: ReactNode }) {
  const [policy, setPolicy] = useState(cachedPolicy);
  const channel = updateChannel();
  const required = requiredUpdate(policy, channel);
  const { t } = useTranslation();
  const { toast } = useToast();
  const lastPoll = useRef(-Infinity);
  const inFlight = useRef(false);
  const announced = useRef(new Set<string>());
  const [message, setMessage] = useState("");
  const [checkingRelease, setCheckingRelease] = useState(false);
  const releaseInFlight = useRef(false);
  const status = useUpdaterStore(s => s.status);
  const info = useUpdaterStore(s => s.updateInfo);
  const progress = useUpdaterStore(s => s.downloadProgress);
  const error = useUpdaterStore(s => s.error);

  useEffect(() => {
    let active = true;
    const poll = async (force = false) => {
      if (inFlight.current || (!force && Date.now() - lastPoll.current < POLICY_POLL_MS)) return;
      if (navigator.onLine === false || document.visibilityState === "hidden") return;
      inFlight.current = true;
      lastPoll.current = Date.now();
      try {
        const next = await fetchClientPolicy();
        if (!active) return;
        setPolicy(next);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)); } catch {}
      } catch { /* an outage must never invent a required update */ }
      finally { inFlight.current = false; }
    };
    void poll(true);
    const timer = window.setInterval(() => void poll(), POLICY_POLL_MS);
    const wake = () => void poll();
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake); document.removeEventListener("visibilitychange", wake); };
  }, []);

  useEffect(() => {
    const a = policy.announcement;
    if (!a || required || announced.current.has(a.id)) return;
    try { if (localStorage.getItem("oryva.announcement." + a.id)) return; } catch {}
    announced.current.add(a.id);
    toast(a.title, "info", { id: "oryva-server-announcement", description: a.text, duration: 15000 });
    try { localStorage.setItem("oryva.announcement." + a.id, "1"); } catch {}
  }, [policy.announcement, required, toast]);

  // The old application routes, auth, player controls and connect UI unmount
  // on lock. Also prevent restored/external play commands from resuming audio.
  useEffect(() => {
    if (!required) return;
    const stop = () => {
      const current = playerEngine.getSnapshot();
      if (current.status === "playing" || current.status === "loading") playerEngine.pause();
    };
    stop();
    return playerEngine.subscribe(stop);
  }, [required]);

  const check = async () => {
    if (!required || !channel || releaseInFlight.current || ["checking", "downloading", "downloaded", "installing"].includes(useUpdaterStore.getState().status)) return;
    setMessage("");
    releaseInFlight.current = true;
    setCheckingRelease(true);
    try {
      if (channel === "electron") {
        await useUpdaterStore.getState().checkForUpdates();
      } else {
        const next = await findNativeRelease(channel, required);
        if (!next) throw new Error("Verified Native release not found");
        useUpdaterStore.getState().offerMobileUpdate(next.offer, next.version);
      }
    } catch { setMessage("The verified update is temporarily unavailable. Retry or open the official release."); }
    finally { releaseInFlight.current = false; setCheckingRelease(false); }
  };
  useEffect(() => { if (required) void check(); }, [required, channel]);
  if (!required) return <>{children}</>;

  const available = !!info && stableVersionCompare(info.version, required) >= 0;
  const checking = checkingRelease || status === "checking";
  const busy = checking || status === "downloading" || status === "installing";
  const update = () => {
    if (status === "downloaded" && available) void useUpdaterStore.getState().installUpdate();
    else if (status === "available" && available) void useUpdaterStore.getState().startDownload();
    else void check();
  };
  return <main className="flex h-full w-full flex-col items-center justify-center gap-6 bg-black p-6 text-center text-white">
    <img src={logo} className="w-24" alt="Oryva" />
    <h1 className="text-3xl font-semibold">Oryva {required}</h1>
    <p>{t("updater.modal_title")} · {t("updater.update_button")}</p>
    <button className="rounded-full bg-white px-8 py-3 font-semibold text-black disabled:opacity-50" onClick={update} disabled={busy}>
      {status === "downloading" ? `${Math.floor(progress?.percent ?? 0)}%` : checking ? t("settings.about.checking_updates") : status === "downloaded" ? t("updater.install_button") : t("updater.update_button")}
    </button>
    {(message || error) && <p role="status" className="max-w-sm text-sm text-white/70">{message || error}</p>}
    <a className="text-sm underline text-white/70" href={RELEASE_PAGE} target="_blank" rel="noopener noreferrer">{t("settings.about.github")}</a>
    <button className="text-sm text-white/60" onClick={async () => {
      try { const next = await fetchClientPolicy(); setPolicy(next); localStorage.setItem(CACHE_KEY, JSON.stringify(next)); setMessage(""); }
      catch { setMessage("Could not check the update policy. Please retry."); }
    }}>{t("settings.about.check_updates")}</button>
    <UpdateToastBridge />
  </main>;
}
