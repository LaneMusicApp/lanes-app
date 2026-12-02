import { isNativeApp } from "@/shared/platform/native";
import { isLowEndDevice } from "@/shared/platform/deviceTier";
import { isWindowVisible, onWindowVisibilityChange } from "@/shared/utils/windowVisibility";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useIsTrackLiked } from "@/features/library/hooks";
import { createPortal } from "react-dom";
import { CloseLine, DownLine, HeartFill, LightningFill, PauseFill, PlayFill, Refresh2Line, Settings6Line, Sparkles2Fill, UpLine, MicOffLine, PawFill } from "@mingcute/react";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useIsMobile } from "@/shared/hooks/useIsMobile";
import { playerEngine, usePlayerStore } from "@/features/player";
import { useTranslation } from "@/languages";
import { useToast } from "@/shared/ui";
import type { Track } from "@/shared/types/track";
import { BeatTracker } from "../vibe/audioAnalyser";
import { isVibeContext, sameSettings, startVibe, storedSettings, storeSettings, vibeSettingsOf } from "../vibe/vibeController";
import {
  VIBE_CHARACTERS,
  VIBE_MOODS,
  type VibeCharacter,
  type VibeLanguage,
  type VibeMood,
  type VibeSettings,
} from "../vibe/vibeTaste";
import { ambientVibePalette, lerpPalette, loadVibePalette, rgba, type VibePalette } from "../vibe/vibePalette";
import { countriesInGroup, COUNTRY_GROUPS, isOtherVibeLanguage, isVibeRegion, OTHER_VIBE_LANGUAGE_KEYS, OTHER_VIBE_LANGUAGES, QUICK_VIBE_FLAGS } from "../vibe/vibeLanguages";
import { useCoverSrc } from "@/features/covers";

// My Vibe: a dark stage with a smoky ring of light that breathes with the
// music, with mood, cover or idle spectrum colours; a like on the
// playing track sends a pulse through it. The title is the play / pause control.

const HERO_HEIGHT = 400;
// the glow spills a little past the section instead of being cut off
const BLEED = 70;

/** one hue per mood: [highlight, main colour, deep shade] */
export const MOOD_PALETTES: Record<VibeMood, VibePalette> = {
  energetic: [
    [255, 150, 120],
    [255, 40, 60],
    [150, 0, 50],
  ],
  happy: [
    [255, 240, 120],
    [255, 176, 0],
    [200, 80, 0],
  ],
  calm: [
    [210, 240, 232],
    [120, 170, 160],
    [50, 80, 84],
  ],
  sad: [
    [170, 175, 255],
    [90, 70, 255],
    [50, 20, 160],
  ],
};

/** no mood picked: a violet-magenta glow */
const NEUTRAL_PALETTE: VibePalette = [
  [255, 170, 245],
  [210, 40, 210],
  [100, 10, 150],
];

/** the swatch for each mood in the settings */
const MOOD_SWATCH: Record<VibeMood, string> = {
  energetic: "linear-gradient(160deg,#ff9a8a,#ff3c46 55%,#aa143c)",
  happy: "linear-gradient(160deg,#ffec96,#ffaa1e 55%,#dc640a)",
  calm: "linear-gradient(160deg,#e1ebe8,#96afaa 55%,#506468)",
  sad: "linear-gradient(160deg,#bebeff,#685af5 55%,#4628aa)",
};

const CHARACTER_ICON: Record<VibeCharacter, { Icon: typeof HeartFill; color: string }> = {
  favorite: { Icon: HeartFill, color: "#ff3b5c" },
  unfamiliar: { Icon: Sparkles2Fill, color: "#ffc531" },
  popular: { Icon: LightningFill, color: "var(--text-primary)" },
};

export interface MyVibeHeroProps {
  liked?: Track[];
  recent?: Track[];
  trending?: Track[];
  /** desktop: the vibe fills the whole view */
  expanded?: boolean;
  onToggleExpanded?: () => void;
}

/** radius of the ring at angle `a`: a slow wobble plus a kick on the bass */
function ringRadius(a: number, t: number, bass: number): number {
  return (
    1 +
    0.06 * Math.sin(3 * a + t * 0.9) +
    0.045 * Math.sin(5 * a - t * 1.3 + 1.1) +
    0.03 * Math.sin(2 * a + t * 0.5 + 2.4) +
    bass * 0.07
  );
}

function traceRing(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, t: number, bass: number, squash: number) {
  const n = 96;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = r * ringRadius(a, t, bass);
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr * squash;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/** Apple's flag emoji, as everywhere else in the app (react-apple-emojis) */
function VibeFlag({ country, size = 24 }: { country: string; size?: number }) {
  return <img src={`${import.meta.env.BASE_URL}vibe-flags/${country}.png`} alt="" width={size} height={size} draggable={false} />;
}

export default function MyVibeHero({ liked, recent, trending, expanded = false, onToggleExpanded }: MyVibeHeroProps) {
  const { t, locale } = useTranslation();
  const languageDialog = useRef<HTMLDialogElement>(null);
  const languageDialogTitle = useId();
  const { toast } = useToast();
  const launchRevision = useRef(0);
  useEffect(() => () => { launchRevision.current++; }, []);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const silkRef = useRef<HTMLCanvasElement>(null);
  const bloomRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const status = usePlayerStore((s) => s.status);
  const playbackContext = usePlayerStore((s) => s.playbackContext);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const [starting, setStarting] = useState(false);
  const [settings, setSettings] = useState<VibeSettings>(() => storedSettings());
  const [lastCharacterIndex, setLastCharacterIndex] = useState(() =>
    Math.max(0, VIBE_CHARACTERS.indexOf(storedSettings().character ?? "favorite")),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const isMobile = useIsMobile();
  // Weak phones use smaller blur radii; the GPU re-blurs these layers on every frame.
  const [weakDevice] = useState(() => isLowEndDevice());
  const mood = settings.mood;

  const vibeActive = isVibeContext(playbackContext) && !!currentTrack;
  const isPlaying = status === "playing" || status === "loading";
  const playingSettings = vibeSettingsOf(playbackContext);
  const sameAsPlaying = !!playingSettings && sameSettings(playingSettings, settings);
  const vibePlaying = vibeActive && isPlaying && sameAsPlaying;

  const live = useRef({ playing: false, target: NEUTRAL_PALETTE as VibePalette, pulse: 0, covered: false, ambient: false });
  live.current.playing = status === "playing" && vibeActive;
  live.current.ambient = !mood && (!currentTrack || !isPlaying);
  const fullscreenOpen = usePlayerStore((s) => s.fullscreen);
  live.current.covered = !!fullscreenOpen || settingsOpen;
  const resumeRef = useRef<() => void>(() => {});
  useEffect(() => { resumeRef.current(); }, [status, vibeActive, fullscreenOpen, settingsOpen]);

  // Colours follow the mood or cover; an empty player cycles through the spectrum.
  const cover = useCoverSrc(currentTrack?.coverUrl);
  useEffect(() => {
    if (mood) {
      live.current.target = MOOD_PALETTES[mood];
      return;
    }
    if (!currentTrack) {
      live.current.target = NEUTRAL_PALETTE;
      return;
    }
    let cancelled = false;
    void loadVibePalette(cover || currentTrack.coverUrl).then((p) => {
      if (!cancelled) live.current.target = p;
    });
    return () => {
      cancelled = true;
    };
  }, [mood, cover, currentTrack]);

  // a like on the playing track sends a pulse through the ring
  const currentLiked = useIsTrackLiked(currentTrack?.id);
  const likedRef = useRef<{ id?: string; liked: boolean }>({ liked: false });
  useEffect(() => {
    const prev = likedRef.current;
    if (prev.id === currentTrack?.id && !prev.liked && currentLiked) live.current.pulse = 1;
    likedRef.current = { id: currentTrack?.id, liked: currentLiked };
  }, [currentLiked, currentTrack?.id]);

  useEffect(() => {
    const glowCanvas = canvasRef.current;
    const silkCanvas = silkRef.current;
    const bloomCanvas = bloomRef.current;
    const wrap = wrapRef.current;
    if (!glowCanvas || !silkCanvas || !bloomCanvas || !wrap) return;
    const glow = glowCanvas.getContext("2d");
    const silk = silkCanvas.getContext("2d");
    const bloom = bloomCanvas.getContext("2d");
    if (!glow || !silk || !bloom) return;
    const gc: CanvasRenderingContext2D = glow;
    const sc: CanvasRenderingContext2D = silk;
    const bc: CanvasRenderingContext2D = bloom;

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const lite = isNativeApp() || window.innerWidth < 700;
    const weak = weakDevice;
    const frameMs = weak ? 66 : lite ? 50 : 1000 / 60;
    const curvePoints = weak ? 32 : lite ? 40 : 72;
    const gradientStops = weak ? 10 : lite ? 14 : 36;
    const directions = Array.from({ length: curvePoints }, (_, i) => {
      const angle = (i / curvePoints) * Math.PI * 2;
      return { angle, x: Math.cos(angle), y: Math.sin(angle) * 0.9 };
    });
    const pointX = new Float64Array(curvePoints);
    const pointY = new Float64Array(curvePoints);
    const lightStops = new Float64Array(gradientStops + 1);
    let lightTime = Number.NaN;
    const tracker = new BeatTracker();
    let palette: VibePalette = live.current.target;
    let raf = 0;
    let scrollResumeTimer: ReturnType<typeof setTimeout> | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let needsResize = false;
    let last = performance.now();
    let nextDraw = 0;
    let time = Math.random() * 100;
    let visible = true;
    let scrolling = false;
    let w = 0;
    let h = 0;
    let contentWidth = 0;
    let glowScale = 1;
    let silkScale = 1;
    let bloomScale = 1;
    const sizeCanvas = (canvas: HTMLCanvasElement, scale: number) => {
      const width = Math.max(1, Math.round(w * scale));
      const height = Math.max(1, Math.round(h * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    };

    const resize = () => {
      const rect = glowCanvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      contentWidth = wrap.clientWidth || w;
      glowScale = weak ? 0.28 : lite ? 0.35 : 0.75;
      bloomScale = weak ? 0.28 : lite ? 0.35 : 0.6;
      silkScale = Math.min(weak ? 1.25 : lite ? 1.35 : 2.5, window.devicePixelRatio || 1);
      sizeCanvas(glowCanvas, glowScale);
      sizeCanvas(bloomCanvas, bloomScale);
      sizeCanvas(silkCanvas, silkScale);
    };
    resize();
    const ro = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        needsResize = true;
        syncAnimation();
      }, 100);
    });
    ro.observe(glowCanvas);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      syncAnimation();
    });
    io.observe(wrap);

    /** how lit the ring is at angle `a`: two soft lobes drifting around */
    const light = (a: number, t: number) => {
      const lobe = (center: number, width: number) => Math.pow(Math.max(0, Math.cos(a - center)), width);
      return 0.12 + 0.88 * Math.max(lobe(-1.9 + Math.sin(t * 0.23) * 0.7, 2), 0.85 * lobe(1.3 + Math.cos(t * 0.19) * 0.8, 3));
    };

    /** one smooth closed curve (quadratic through midpoints: no corners) */
    const strand = (cx: number, cy: number, r: number, t: number, b: number) => {
      const n = curvePoints;
      for (let i = 0; i < n; i++) {
        const { angle, x, y } = directions[i];
        const radius = r * ringRadius(angle, t, b);
        pointX[i] = cx + x * radius;
        pointY[i] = cy + y * radius;
      }
      const path = new Path2D();
      path.moveTo((pointX[n - 1] + pointX[0]) / 2, (pointY[n - 1] + pointY[0]) / 2);
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        path.quadraticCurveTo(pointX[i], pointY[i], (pointX[i] + pointX[next]) / 2, (pointY[i] + pointY[next]) / 2);
      }
      path.closePath();
      return path;
    };

    /** colour that brightens and fades around the circle, smoothly (conic gradient) */
    const lit = (c: CanvasRenderingContext2D, cx: number, cy: number, t: number, color: (k: number) => [number, number, number], alpha: number) => {
      if (typeof c.createConicGradient !== "function") return rgba(color(0.7), alpha * 0.7);
      const g = c.createConicGradient(0, cx, cy);
      const stops = gradientStops;
      if (lightTime !== t) {
        lightTime = t;
        for (let i = 0; i <= stops; i++) lightStops[i] = light((i / stops) * Math.PI * 2, t);
      }
      for (let i = 0; i <= stops; i++) {
        const k = lightStops[i];
        g.addColorStop(i / stops, rgba(color(k), Math.min(1, alpha * k)));
      }
      return g;
    };

    const blend = (from: [number, number, number], to: [number, number, number], k: number): [number, number, number] => [
      from[0] + (to[0] - from[0]) * k,
      from[1] + (to[1] - from[1]) * k,
      from[2] + (to[2] - from[2]) * k,
    ];

    function frame(now: number) {
      raf = 0;
      if (!canAnimate()) return;
      if (now + 1 < nextDraw) {
        raf = requestAnimationFrame(frame);
        return;
      }
      nextDraw = Math.max(nextDraw + frameMs, now);
      if (needsResize) {
        needsResize = false;
        resize();
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      const { bass, level } = tracker.next(dt, live.current.playing);
      const motion = reduced ? 0.3 : 1;
      time += dt * (0.8 + level * 1.4) * motion;
      const target = live.current.ambient ? ambientVibePalette(now / 1000) : live.current.target;
      palette = lerpPalette(palette, target, Math.min(1, dt * 2.5));
      live.current.pulse *= Math.exp(-dt * 2.6);
      const pulse = live.current.pulse;
      const [hi, main, deep] = palette;
      const b = bass * motion + pulse * 0.9;

      // The canvas can also cover the sidebar on the left; center the ring over the controls.
      const cx = w - contentWidth / 2;
      const heroH = Math.max(1, h - BLEED);
      const cy = BLEED + heroH / 2;
      const R = Math.min(contentWidth * 0.4, heroH * 0.42, heroH > HERO_HEIGHT + 50 ? 440 : 280) * (1 + pulse * 0.07);
      const white: [number, number, number] = [255, 255, 255];

      // ---- glow layer (low-res, blurred by CSS): coloured light around a dark centre
      gc.setTransform(glowScale, 0, 0, glowScale, 0, 0);
      gc.clearRect(0, 0, w, h);
      const field = gc.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 3.2);
      field.addColorStop(0, rgba(main, 1));
      field.addColorStop(0.25, rgba(main, 0.8 + pulse * 0.2));
      field.addColorStop(0.55, rgba(deep, 0.55));
      field.addColorStop(1, rgba(deep, 0));
      gc.fillStyle = field;
      gc.fillRect(0, 0, w, h);
      gc.globalCompositeOperation = "lighter";
      for (let i = 0; i < (lite ? 2 : 3); i++) {
        const a = time * (0.18 + i * 0.07) + i * 2.1;
        const px = cx + Math.cos(a) * R * (1.25 + 0.25 * Math.sin(time * 0.3 + i));
        const py = cy + Math.sin(a) * R * (1.05 + 0.2 * Math.cos(time * 0.27 + i));
        const patch = gc.createRadialGradient(px, py, 0, px, py, R * 0.9);
        patch.addColorStop(0, rgba(hi, 0.5 + b * 0.25));
        patch.addColorStop(1, rgba(hi, 0));
        gc.fillStyle = patch;
        gc.fillRect(px - R, py - R, R * 2, R * 2);
      }
      // a broad band of light along the edge of the dark shape
      gc.strokeStyle = lit(gc, cx, cy, time, (k) => blend(main, hi, k), 1);
      gc.lineWidth = R * 0.34;
      gc.stroke(strand(cx, cy, R * 1.02, time + 0.6, b));
      if (pulse > 0.02) {
        // the like: a wave of light running outward
        gc.strokeStyle = rgba(hi, pulse);
        gc.lineWidth = R * 0.18;
        gc.stroke(strand(cx, cy, R * (1.1 + (1 - pulse) * 0.6), time, 0));
      }
      gc.globalCompositeOperation = "destination-out";
      gc.fillStyle = "rgba(0,0,0,0.97)";
      gc.fill(strand(cx, cy, R * 0.92, time, b));
      gc.globalCompositeOperation = "source-over";

      // Fine neon tubes with a white-hot core and a blurred bloom layer.
      sc.setTransform(silkScale, 0, 0, silkScale, 0, 0);
      sc.clearRect(0, 0, w, h);
      bc.setTransform(bloomScale, 0, 0, bloomScale, 0, 0);
      bc.clearRect(0, 0, w, h);
      sc.globalCompositeOperation = "lighter";
      bc.globalCompositeOperation = "lighter";
      sc.lineJoin = "round";
      bc.lineJoin = "round";
      const strands = weak ? 4 : lite ? 4 : 9;
      for (let i = 0; i < strands; i++) {
        const t = time + i * 0.31;
        // strands bunch near the dark edge and spread outward
        const spread = Math.pow(i / (strands - 1), 1.35);
        const r = R * (0.93 + spread * 0.42);
        const ox = cx + Math.sin(time * 0.45 + i * 1.7) * R * 0.035;
        const oy = cy + Math.cos(time * 0.38 + i * 1.3) * R * 0.025;
        const fade = 1 - spread * 0.72;
        const thick = i % 3 === 0 ? 1.6 : 1; // a few stronger tubes among fine threads

        const path = strand(ox, oy, r, t, b);
        bc.strokeStyle = lit(bc, cx, cy, t, (k) => blend(main, hi, k * 0.6), 0.95 * fade);
        bc.lineWidth = 14 * thick;
        bc.stroke(path);

        sc.strokeStyle = lit(sc, cx, cy, t, (k) => blend(main, hi, k), 0.9 * fade);
        sc.lineWidth = 3.2 * thick;
        sc.stroke(path);
        // white-hot core
        sc.strokeStyle = lit(sc, cx, cy, t, (k) => blend(hi, white, k), 0.95 * fade);
        sc.lineWidth = 1.4 * thick;
        sc.stroke(path);
      }
      sc.globalCompositeOperation = "source-over";
      bc.globalCompositeOperation = "source-over";

      raf = requestAnimationFrame(frame);
    }

    function canAnimate() {
      return visible && isWindowVisible() && !scrolling && !live.current.covered;
    }

    function syncAnimation() {
      if (!canAnimate()) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else if (!raf) {
        last = performance.now();
        nextDraw = last;
        raf = requestAnimationFrame(frame);
      }
    }

    resumeRef.current = syncAnimation;
    const onScroll = () => {
      scrolling = true;
      syncAnimation();
      if (scrollResumeTimer) clearTimeout(scrollResumeTimer);
      scrollResumeTimer = setTimeout(() => {
        scrollResumeTimer = null;
        scrolling = false;
        syncAnimation();
      }, 180);
    };
    const stopWatchingVisibility = onWindowVisibilityChange(syncAnimation);
    window.addEventListener("focus", syncAnimation);
    window.addEventListener("blur", syncAnimation);
    // Give touch scrolling the GPU while the page is moving. The hero resumes
    // its ambient animation shortly after the user's finger lifts.
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    syncAnimation();
    return () => {
      cancelAnimationFrame(raf);
      if (scrollResumeTimer) clearTimeout(scrollResumeTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      ro.disconnect();
      io.disconnect();
      resumeRef.current = () => {};
      stopWatchingVisibility();
      window.removeEventListener("focus", syncAnimation);
      window.removeEventListener("blur", syncAnimation);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [weakDevice]);

  const launch = async (next: VibeSettings) => {
    const revision = ++launchRevision.current;
    setStarting(true);
    try {
      const started = await startVibe(next, { liked, recent, trending });
      if (started === false && revision === launchRevision.current) toast(t("home.vibe.start_failed"), "error");
    } catch {
      if (revision === launchRevision.current) toast(t("home.vibe.start_failed"), "error");
    } finally {
      if (revision === launchRevision.current) setStarting(false);
    }
  };

  const onMainClick = () => {
    if (starting) return;
    if (vibeActive && sameAsPlaying) {
      if (isPlaying) playerEngine.pause();
      else playerEngine.resume();
      return;
    }
    void launch(settings);
  };

  /** pick an option of a group, or clear it when it's picked already */
  const toggle = <K extends keyof VibeSettings>(key: K, value: NonNullable<VibeSettings[K]>) => {
    const next = { ...settings, [key]: settings[key] === value ? null : value } as VibeSettings;
    if (key === "character") {
      setLastCharacterIndex(Math.max(0, VIBE_CHARACTERS.indexOf(value as VibeCharacter)));
    }
    setSettings(next);
    storeSettings(next);
    // already listening: the stream follows the new settings right away
    if (vibeActive || starting) void launch(next);
  };

  const languageNames = new Intl.DisplayNames(locale, { type: "language" });
  const countryNames = new Intl.DisplayNames(locale, { type: "region" });
  const chosenOther = isOtherVibeLanguage(settings.language) ? settings.language : null;
  const languageSlot = settings.language === "russian" ? 0 : settings.language === "english" ? 1 : chosenOther ? 2 : -1;
  const label = {
    character: (c: VibeCharacter) => t(`home.vibe.character_${c}`),
    mood: (m: VibeMood) => t(`home.vibe.mood_${m}`),
    language: (l: VibeLanguage) => {
      if (isVibeRegion(l)) return countryNames.of(OTHER_VIBE_LANGUAGES[l][1]) ?? OTHER_VIBE_LANGUAGES[l][1];
      const language = isOtherVibeLanguage(l) ? OTHER_VIBE_LANGUAGES[l][0] : null;
      const name = language && languageNames.of(language);
      return name ? name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) : t(`home.vibe.language_${l}`);
    },
  };
  const active: { key: keyof VibeSettings; text: string }[] = [
    ...(settings.character ? [{ key: "character" as const, text: label.character(settings.character) }] : []),
    ...(settings.mood ? [{ key: "mood" as const, text: label.mood(settings.mood) }] : []),
    ...(settings.language ? [{ key: "language" as const, text: label.language(settings.language) }] : []),
  ];
  const resetSettings = () => {
    const next = { character: null, mood: null, language: null };
    setSettings(next);
    storeSettings(next);
    if (vibeActive || starting) void launch(next);
  };
  const clear = (key: keyof VibeSettings) => {
    const next = { ...settings, [key]: null };
    setSettings(next);
    storeSettings(next);
    if (vibeActive || starting) void launch(next);
  };

  return (
    <section
      ref={wrapRef}
      data-vibe-expanded={expanded ? "" : undefined}
      className="lane-vibe-hero relative w-full select-none overflow-visible"
      style={{
        height: expanded ? "100%" : HERO_HEIGHT,
        marginTop: "var(--lane-safe-top, 0px)",
      }}
      aria-label={t("home.vibe.title")}
    >
      {(["glow", "bloom", "silk"] as const).map((layer) => (
        <canvas
          key={layer}
          ref={layer === "glow" ? canvasRef : layer === "bloom" ? bloomRef : silkRef}
          className="pointer-events-none absolute"
          style={{
            top: -BLEED,
            left: "calc(-1 * var(--lane-vibe-bleed, 0px))",
            width: "calc(100% + var(--lane-vibe-bleed, 0px))",
            height: expanded ? `calc(100% + ${BLEED}px)` : HERO_HEIGHT + BLEED,
            filter:
              layer === "glow"
                ? weakDevice ? "blur(12px) saturate(1.4)" : "blur(20px) saturate(1.4)"
                : layer === "bloom"
                  ? weakDevice ? "blur(6px) saturate(1.3)" : "blur(9px) saturate(1.3)"
                  : "none",
            // the light fades out downward: a smooth hand-off into the page
            WebkitMaskImage: "linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)",
            maskImage: "linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)",
          }}
          aria-hidden="true"
        />
      ))}
      {/* a whisper of grain: keeps the big gradients from banding */}
      <div
        className="pointer-events-none absolute inset-x-0"
        aria-hidden="true"
        style={{
          top: -BLEED,
          left: "calc(-1 * var(--lane-vibe-bleed, 0px))",
          height: expanded ? `calc(100% + ${BLEED}px)` : HERO_HEIGHT + BLEED,
          backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)' opacity='0.55'/></svg>")`,
          opacity: isMobile ? 0 : 0.07,
          mixBlendMode: "overlay",
          WebkitMaskImage: "linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)",
          maskImage: "linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)",
        }}
      />
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-[14px]">
        <button
          type="button"
          onClick={onMainClick}
          disabled={starting}
          aria-label={vibePlaying ? t("common.pause") : t("home.vibe.play")}
          className="group inline-flex items-center gap-[12px] border-none bg-transparent p-0 text-text-primary cursor-pointer disabled:opacity-70"
          style={{ fontFamily: "var(--font-inter), sans-serif" }}
        >
          <span className="inline-flex h-[30px] w-[30px] items-center justify-center transition-transform duration-200 group-hover:scale-110 group-active:scale-95">
            {starting ? (
              <span className="h-[22px] w-[22px] animate-spin rounded-full border-[2.5px] border-current/25 border-t-current" />
            ) : vibePlaying ? (
              <PauseFill size={30} />
            ) : (
              <PlayFill size={30} />
            )}
          </span>
          <span className="text-[34px] font-[750] leading-none tracking-tight dark:[text-shadow:0_2px_24px_rgba(0,0,0,0.6)]">
            {t("home.vibe.title")}
          </span>
        </button>

        <div className="flex items-center justify-center gap-[8px] px-[16px]">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label={t("home.vibe.settings")}
            data-tooltip={t("home.vibe.settings")}
            className="inline-flex h-[36px] w-[36px] items-center justify-center rounded-[12px] border-0 bg-bg-toolbox-active text-text-primary hover:bg-border-alpha-33 active:scale-[0.97] transition-all cursor-pointer"
          >
            <Settings6Line size={18} />
          </button>
          {!isMobile && onToggleExpanded && (
            <button
              type="button"
              onClick={onToggleExpanded}
              aria-label={expanded ? t("home.vibe.collapse") : t("home.vibe.expand")}
              title={expanded ? t("home.vibe.collapse") : t("home.vibe.expand")}
              className="inline-flex h-[36px] w-[36px] items-center justify-center rounded-[12px] border-0 bg-bg-toolbox-active text-text-primary hover:bg-border-alpha-33 active:scale-[0.97] transition-all cursor-pointer"
            >
              {expanded ? <UpLine size={18} /> : <DownLine size={18} />}
            </button>
          )}
        </div>
        {active.length > 0 && (
          <div className="flex max-w-full flex-wrap items-center justify-center gap-[8px] px-[16px]">
            {active.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex h-[36px] items-center gap-[6px] rounded-[12px] border-0 bg-bg-toolbox-active pl-[14px] pr-[8px] text-[13.5px] font-[550] text-text-primary shadow-[0_6px_24px_rgba(0,0,0,0.16)]"
                style={{
                  backdropFilter: "blur(20px) saturate(1.4)",
                  WebkitBackdropFilter: "blur(20px) saturate(1.4)",
                }}
              >
                {chip.text}
                <button
                  type="button"
                  onClick={() => clear(chip.key)}
                  aria-label={t("common.remove") || "Remove"}
                  className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[8px] border-none bg-transparent text-text-secondary hover:text-text-primary cursor-pointer"
                >
                  <CloseLine size={14} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {createPortal(
        <AnimatePresence>
          {settingsOpen && (
            <motion.div
              key="vibe-settings"
              className="fixed inset-0 z-[200]"
              initial={{ opacity: 1 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
            >
              <div className="lane-sheet-dimmer absolute inset-0" onClick={() => setSettingsOpen(false)} />
              <motion.div
                role="dialog"
                aria-label={t("home.vibe.settings")}
                className={
                  isMobile
                    ? "lane-frost-sheet lane-vibe-settings-sheet absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-3xl px-[16px] pt-[10px]"
                    : "absolute right-[12px] top-[12px] bottom-[12px] w-[440px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-border-alpha-14 bg-bg-surface px-[18px] pt-[16px] shadow-[0_20px_60px_rgba(0,0,0,0.5)]"
                }
                style={{ paddingBottom: "calc(var(--lane-safe-bottom, 0px) + 20px)", fontFamily: "var(--font-inter), sans-serif" }}
                initial={isMobile ? { y: "100%" } : { x: "calc(100% + 24px)" }}
                animate={isMobile ? { y: 0 } : { x: 0 }}
                exit={isMobile ? { y: "100%" } : { x: "calc(100% + 24px)" }}
                transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                // phones: pull the sheet down to close it
                drag={isMobile ? "y" : false}
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.8 }}
                dragListener={isMobile}
                onDragEnd={(_, info) => {
                  if (info.offset.y > 110 || info.velocity.y > 600) setSettingsOpen(false);
                }}
              >
                {isMobile && <div className="mx-auto mb-[10px] h-[4px] w-[38px] rounded-full bg-border-alpha-33" />}
                <div className="mb-[14px] flex items-center justify-between gap-[12px]">
                  <h3 className="m-0 text-[20px] font-[700] tracking-tight text-text-primary">{t("home.vibe.customize")}</h3>
                  <div className="flex items-center gap-[8px]">
                    <button
                      type="button"
                      onClick={resetSettings}
                      disabled={!settings.character && !settings.mood && !settings.language}
                      aria-label={t("home.vibe.reset")}
                      title={t("home.vibe.reset")}
                      className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border-none bg-bg-toolbox text-text-primary hover:bg-bg-toolbox-active disabled:opacity-35 cursor-pointer"
                    >
                      <Refresh2Line size={17} />
                    </button>
                    {/* phones close it with a swipe down (or a tap outside) */}
                    {!isMobile && (
                      <button
                        type="button"
                        onClick={() => setSettingsOpen(false)}
                        aria-label={t("common.close") || "Close"}
                        className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border-none bg-bg-toolbox text-text-primary hover:bg-bg-toolbox-active cursor-pointer"
                      >
                        <CloseLine size={17} />
                      </button>
                    )}
                  </div>
                </div>

            <p className="m-0 mt-[6px] mb-[10px] text-[14px] font-[600] leading-[18px] text-text-secondary">{t("home.vibe.by_character")}</p>
            <LayoutGroup id="vibe-character-selector">
            <div className="relative grid w-full grid-cols-3 rounded-xl bg-bg-elevated p-[4px]" role="tablist">
              <motion.span
                aria-hidden
                className="pointer-events-none absolute bottom-[4px] left-[4px] top-[4px] z-0 rounded-lg bg-bg-surface dark:bg-bg-toolbox-active"
                style={{ width: "calc((100% - 8px) / 3)" }}
                animate={{
                  x: `${(settings.character ? Math.max(0, VIBE_CHARACTERS.indexOf(settings.character)) : lastCharacterIndex) * 100}%`,
                  opacity: settings.character ? 1 : 0,
                }}
                transition={{
                  x: { type: "spring", stiffness: 220, damping: 24, mass: 0.8 },
                  opacity: { duration: 0.18, ease: "easeOut" },
                }}
              />
              {VIBE_CHARACTERS.map((c) => {
                const on = settings.character === c;
                const { Icon, color } = CHARACTER_ICON[c];
                return (
                  <button
                    key={c}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => toggle("character", c)}
                    className="relative z-10 inline-flex h-[64px] min-w-0 flex-col items-center justify-center gap-[4px] rounded-lg border-0 bg-transparent px-[8px] cursor-pointer select-none active:scale-[0.97]"
                  >
                    <Icon className="relative z-10 shrink-0" size={22} style={{ color, filter: "drop-shadow(0 3px 8px rgba(0,0,0,0.35))" }} />
                    <span className="relative z-10 truncate text-[12px] font-[550] leading-[15px] text-text-primary">{label.character(c)}</span>
                  </button>
                );
              })}
              <span
                className="pointer-events-none absolute bottom-[4px] left-1/3 top-[4px] z-20 w-px bg-border-alpha-33 transition-opacity duration-150"
                style={{ opacity: settings.character === "favorite" || settings.character === "unfamiliar" ? 0 : 1 }}
              />
              <span
                className="pointer-events-none absolute bottom-[4px] left-2/3 top-[4px] z-20 w-px bg-border-alpha-33 transition-opacity duration-150"
                style={{ opacity: settings.character === "unfamiliar" || settings.character === "popular" ? 0 : 1 }}
              />
            </div>
            </LayoutGroup>

            <p className="m-0 mt-[24px] mb-[12px] text-[14px] font-[600] text-text-secondary">{t("home.vibe.by_mood")}</p>
            <div className="grid grid-cols-4 gap-[8px]">
              {VIBE_MOODS.map((m) => {
                const on = settings.mood === m;
                return (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle("mood", m)}
                    className="flex flex-col items-center gap-[8px] border-none bg-transparent p-0 cursor-pointer"
                  >
                    <span
                      className={`h-[64px] w-[64px] rounded-full transition-all ${on ? "ring-[3px] ring-text-primary ring-offset-[3px] ring-offset-bg-surface scale-105" : ""}`}
                      style={{ background: MOOD_SWATCH[m] }}
                    />
                    <span className="text-[13.5px] font-[550] text-text-primary">{label.mood(m)}</span>
                  </button>
                );
              })}
            </div>

            <p className="m-0 mt-[24px] mb-[12px] text-[14px] font-[600] text-text-secondary">{t("home.vibe.by_language")}</p>
            {/* one switch for the language (tap the picked one again to clear it),
                and "no vocals" on its own */}
            <LayoutGroup id="vibe-language-selector">
            <div className="flex w-full flex-nowrap items-center gap-[6px]">
              {/* library-style switch, flags only, with dividers */}
              <div className="relative grid min-w-0 flex-1 grid-cols-3 rounded-xl bg-bg-elevated p-[4px]" role="group" aria-label={t("home.vibe.by_language")}>
                <motion.span
                  aria-hidden
                  className="pointer-events-none absolute bottom-[4px] left-[4px] top-[4px] z-0 rounded-lg bg-bg-surface dark:bg-bg-toolbox-active"
                  style={{ width: "calc((100% - 8px) / 3)" }}
                  animate={{
                     x: `${Math.max(0, languageSlot) * 100}%`,
                     opacity: languageSlot >= 0 ? 1 : 0,
                  }}
                  transition={{ type: "spring", stiffness: 220, damping: 24, mass: 0.8 }}
                />
                {(["russian", "english"] as const).map((l) => {
                  const on = settings.language === l;
                  return (
                    <button
                      key={l}
                      type="button"
                      aria-pressed={on}
                      title={label.language(l)}
                      aria-label={label.language(l)}
                      onClick={() => toggle("language", l)}
                      className="relative z-10 inline-flex h-[36px] min-w-0 items-center justify-center rounded-lg border-0 bg-transparent px-[12px] cursor-pointer select-none active:scale-[0.97]"
                    >
                      <span className={`relative z-10 transition-opacity ${on ? "" : "opacity-75"}`}>
                        <VibeFlag country={QUICK_VIBE_FLAGS[l]} />
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={chosenOther ? `${t("home.vibe.other_languages")}: ${label.language(chosenOther)}` : t("home.vibe.other_languages")}
                  title={chosenOther ? label.language(chosenOther) : t("home.vibe.other_languages")}
                  onClick={() => languageDialog.current?.showModal()}
                  className="relative z-10 inline-flex h-[36px] min-w-0 items-center justify-center gap-1 rounded-lg border-0 bg-transparent px-[6px] text-text-secondary cursor-pointer active:scale-[0.97]"
                >
                  <VibeFlag country={chosenOther ? OTHER_VIBE_LANGUAGES[chosenOther][1] : "more"} />
                  <DownLine size={12} aria-hidden />
                </button>
                <span
                  className="pointer-events-none absolute bottom-[8px] left-1/3 top-[8px] z-20 w-px bg-border-alpha-33 transition-opacity duration-150"
                  style={{ opacity: languageSlot === 0 || languageSlot === 1 ? 0 : 1 }}
                />
                <span
                  className="pointer-events-none absolute bottom-[8px] left-2/3 top-[8px] z-20 w-px bg-border-alpha-33 transition-opacity duration-150"
                  style={{ opacity: languageSlot === 1 || languageSlot === 2 ? 0 : 1 }}
                />
              </div>
              {/* "no vocals" on its own */}
              <button
                type="button"
                aria-pressed={settings.language === "instrumental"}
                title={label.language("instrumental")}
                aria-label={label.language("instrumental")}
                onClick={() => toggle("language", "instrumental")}
                className={`inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border-0 cursor-pointer transition-colors active:scale-[0.97] ${
                  settings.language === "instrumental"
                    ? "bg-btn-primary-bg text-btn-primary-text"
                    : "bg-bg-elevated text-text-secondary hover:text-text-primary"
                }`}
              >
                <MicOffLine size={21} />
              </button>
              {/* мьюс: the channel */}
              <button
                type="button"
                title="мьюс"
                aria-label="мьюс"
                onClick={() => window.open("https://t.me/justchannelor", "_blank", "noopener,noreferrer")}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border-0 bg-bg-elevated text-text-secondary hover:text-text-primary cursor-pointer transition-colors active:scale-[0.97]"
              >
                <PawFill size={21} />
              </button>
            </div>
            </LayoutGroup>
            <dialog
              ref={languageDialog}
              aria-labelledby={languageDialogTitle}
              onClick={(event) => {
                if (event.target === event.currentTarget) event.currentTarget.close();
              }}
              className="fixed inset-0 m-auto w-[calc(100%_-_24px)] max-w-[800px] overflow-visible rounded-2xl border border-border-alpha-33 bg-bg-surface p-0 text-text-primary shadow-2xl backdrop:bg-black/60"
            >
              <div className="flex max-h-[min(84dvh,620px)] flex-col gap-4 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-3">
                  <h2 id={languageDialogTitle} className="m-0 text-[16px] font-semibold">{t("home.vibe.other_languages")}</h2>
                  <button
                    type="button"
                    aria-label={t("common.close")}
                    onClick={() => languageDialog.current?.close()}
                    className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-text-secondary hover:text-text-primary"
                  >
                    <CloseLine size={18} />
                  </button>
                </div>
                <div className="no-scrollbar min-h-0 space-y-5 overflow-y-auto overscroll-contain">
                  {COUNTRY_GROUPS.map(group => {
                    const languages = countriesInGroup(OTHER_VIBE_LANGUAGE_KEYS, group, l => OTHER_VIBE_LANGUAGES[l][1]);
                    return (
                      <section key={group}>
                        <h3 className="m-0 mb-2.5 flex items-center gap-3 text-[13px] font-semibold text-text-secondary">
                          {t(`home.country_group.${group}`)}
                          <span aria-hidden className="h-px flex-1 bg-border-alpha-33" />
                        </h3>
                        <div className="grid grid-cols-5 gap-2.5 min-[460px]:grid-cols-8 min-[680px]:grid-cols-12">
                          {languages.map(l => {
                            const country = OTHER_VIBE_LANGUAGES[l][1];
                            const selected = l === chosenOther;
                            const name = isVibeRegion(l) ? label.language(l) : `${label.language(l)} · ${countryNames.of(country)}`;
                            return (
                              <button
                                key={l}
                                type="button"
                                aria-pressed={selected}
                                aria-label={name}
                                title={name}
                                onClick={() => {
                                  languageDialog.current?.close();
                                  toggle("language", l);
                                }}
                                className={`grid aspect-square min-w-0 cursor-pointer place-items-center rounded-lg border-0 p-0 active:scale-[0.97] ${
                                  selected ? "bg-bg-toolbox-active ring-1 ring-inset ring-text-secondary" : "bg-bg-elevated hover:bg-bg-toolbox-active"
                                }`}
                              >
                                <VibeFlag country={country} size={34} />
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              </div>
            </dialog>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </section>
  );
}
