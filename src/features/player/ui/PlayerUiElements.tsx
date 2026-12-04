import { useShallow } from "zustand/react/shallow";
import { usePlayerStore } from "../store/playerStore";
import { setArtworkInteracting } from "../store/artworkInteractionStore";
import { coverSwipeIntent, coverSlideScale } from "./coverSwipe";
import { ArtistAvatars } from "@/features/artist/ui/ArtistAvatars";
import { useIsMobile } from "@/shared/hooks/useIsMobile";
import { useState, useRef, useCallback, useEffect, useLayoutEffect, memo } from "react";
import { useLocation } from "react-router-dom";
import {
  SkipNext,
  SkipPrevious,
  Repeat,
  RepeatOne,
  Shuffle,
} from "@solar-icons/react";
import { CheckLine, HeartFill, HeartLine, Music2Fill } from "@mingcute/react";
import {
  PlayerMorphIcon,
  ICON_PLAY,
  ICON_PAUSE,
} from "./morphPlayerIcons";
import { playerEngine } from "../engine/playerEngine";
import { isRadioContext, nextRepeatMode } from "../engine/radioMode";
import { useIsTrackLiked, useLikeTrack, useUnlikeTrack } from "@/features/library/hooks";
import { AnimatePresence, motion, useMotionValue, useTransform, animate } from "framer-motion";
import { ArtistLink } from "@/features/artist";
import { useCoverReady, CoverImage, preloadCoverArt } from "@/features/covers";
import ExplicitBadge from "@/shared/ui/ExplicitBadge";
import { VolumePicker } from "./VolumePicker";
import { TimelineSlider } from "./TimelineSlider";

import { useTranslation } from "@/languages";

const COVER_GAP = 16;
const COVER_SWIPE_CONFIRM_TIMEOUT_MS = 3000;

export function PlayPauseIcon({ status }: { status: string }) {
  const { t } = useTranslation();
  const loading = status === "loading";
  const playing = status === "playing";
  // keep the morph icon mounted through the loading state (spinner overlays
  // it) — unmounting the icon on "loading" would remount MorphIcon when the
  // track starts, which skips the play -> pause morph animation.
  return (
    <span className="relative flex h-[22px] w-[22px] items-center justify-center">
      <span
        className={`absolute inset-0 flex items-center justify-center ${
          loading ? "opacity-0" : ""
        } transition-transform ${playing ? "" : "translate-x-[1px]"}`}
      >
        <PlayerMorphIcon
          icon={playing ? ICON_PAUSE : ICON_PLAY}
          size={22}
        />
      </span>
      {loading && (
        <span
          className="absolute h-[18px] w-[18px] animate-spin rounded-full border-[2px] border-current border-t-transparent"
          aria-label={t("player.loading_playback")}
        />
      )}
    </span>
  );
}

interface PlayerUiElementsProps {
  onDuration?: (duration: number) => void;
  onClose?: () => void;
  layout?: "vertical" | "horizontal";
}

function PlaybackTimeline({ width }: { width: string }) {
  const state = usePlayerStore(useShallow(s => ({ positionMs: s.positionMs, durationMs: s.durationMs, fallbackDuration: s.currentTrack?.durationMs ?? 0 })));
  return <TimelineSlider positionMs={state.positionMs} durationMs={state.durationMs > 0 ? state.durationMs : state.fallbackDuration}
    onSeek={playerEngine.seek.bind(playerEngine)} showTime layout="stacked" size="lg" fillColor="#fff" style={{ width }} />;
}

export const PlayerUiElements = memo(function PlayerUiElements({
  onDuration: _onDuration,
  onClose,
  layout = "vertical",
}: PlayerUiElementsProps) {
  const player = usePlayerStore(useShallow(s => ({ currentTrack: s.currentTrack, queue: s.queue, currentIndex: s.currentIndex, status: s.status, repeat: s.repeat, shuffle: s.shuffle, playbackContext: s.playbackContext })));

  const track = player.currentTrack;
  const coverUrl = track?.coverUrl || "";
  const trackTitle = track?.title || "";
  const trackArtists = track?.artists || "";

  const isMobile = useIsMobile();
  const isLiked = useIsTrackLiked(track?.id);
  const likeMutation = useLikeTrack();
  const unlikeMutation = useUnlikeTrack();
  const togglingRef = useRef(false);

  const handleLikeToggle = useCallback(() => {
    if (!track || togglingRef.current) return;
    togglingRef.current = true;
    const onSettled = () => {
      togglingRef.current = false;
    };
    if (isLiked) {
      unlikeMutation.mutate(track.id, { onSettled });
    } else {
      likeMutation.mutate(track.id, { onSettled });
    }
  }, [track, isLiked, likeMutation, unlikeMutation]);

  const isCoverLoaded = useCoverReady(coverUrl);
  const previousTrack = player.queue[player.currentIndex - 1];
  const nextTrack = player.queue[player.currentIndex + 1];
  const previousCoverUrl = previousTrack?.coverUrl;
  const nextCoverUrl = nextTrack?.coverUrl;
  useEffect(() => {
    void preloadCoverArt(previousCoverUrl);
    void preloadCoverArt(nextCoverUrl);
  }, [previousCoverUrl, nextCoverUrl]);

  // On phones, double-tapping the cover likes the track and shows a burst.
  const [burst, setBurst] = useState(0);
  const coverDragX = useMotionValue(0);
  const coverStep = useRef(1);
  const currentCoverScale = useTransform(coverDragX, x => coverSlideScale(x, coverStep.current, 0));
  const previousCoverScale = useTransform(coverDragX, x => coverSlideScale(x, coverStep.current, -1));
  const nextCoverScale = useTransform(coverDragX, x => coverSlideScale(x, coverStep.current, 1));
  const coverAnimation = useRef<ReturnType<typeof animate> | null>(null);
  const swipeTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef(0);
  const coverPointerStartRef = useRef<{ id: number; x: number; y: number; axis: "x" | "y" | null } | null>(null);
  const returnCoverToCenter = useCallback(() => {
    coverAnimation.current = animate(coverDragX, 0, { type: "spring", stiffness: 350, damping: 32 });
  }, [coverDragX]);
  useLayoutEffect(() => {
    // Reset the offset as the same slide is promoted from neighbor to current.
    coverDragX.jump(0);
    return () => {
      coverAnimation.current?.stop();
      coverAnimation.current = null;
      if (swipeTimeout.current !== null) clearTimeout(swipeTimeout.current);
      swipeTimeout.current = null;
      coverPointerStartRef.current = null;
      setArtworkInteracting(false);
    };
  }, [track?.id, player.currentIndex, isMobile, coverDragX]);
  const onCoverPointerDown = useCallback((e: React.PointerEvent) => {
    if (!isMobile || !e.isPrimary || (e.target as HTMLElement).closest("button")) return;
    if (swipeTimeout.current !== null) return;
    coverAnimation.current?.stop();
    coverAnimation.current = null;
    coverStep.current = e.currentTarget.getBoundingClientRect().width + COVER_GAP;
    coverPointerStartRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null };
  }, [isMobile]);

  const onCoverTap = useCallback(
    (e: React.PointerEvent) => {
      if (!isMobile || (e.target as HTMLElement).closest("button")) return;
      const start = coverPointerStartRef.current;
      if (!start || start.id !== e.pointerId) return;
      coverPointerStartRef.current = null;
      setArtworkInteracting(false);
      const deltaX = e.clientX - start.x;
      const deltaY = e.clientY - start.y;
      const intent = start.axis === "y" ? null : coverSwipeIntent(deltaX, deltaY);
      if (intent) {
        lastTapRef.current = 0;
        e.stopPropagation();
        const neighbor = intent === "next" ? nextTrack : previousTrack;
        const skip = () => intent === "next" ? playerEngine.skipNext() : playerEngine.skipPrevious(Boolean(neighbor));
        if (!neighbor) {
          returnCoverToCenter();
          void skip().catch(() => { /* The player reports playback errors. */ });
          return;
        }
        const destination = intent === "next" ? -coverStep.current : coverStep.current;
        const animation = animate(coverDragX, destination, { duration: 0.18, ease: "easeOut" });
        coverAnimation.current = animation;
        const cancelSwipe = () => {
          if (coverAnimation.current !== animation) return;
          if (swipeTimeout.current !== null) clearTimeout(swipeTimeout.current);
          swipeTimeout.current = null;
          returnCoverToCenter();
        };
        // A forwarded skip can resolve before the remote track actually changes.
        // Keep its preview centered until the cursor moves or confirmation times out.
        swipeTimeout.current = setTimeout(cancelSwipe, COVER_SWIPE_CONFIRM_TIMEOUT_MS);
        void animation.then(async () => {
          if (coverAnimation.current === animation) await skip();
        }).catch(cancelSwipe);
        return;
      }
      returnCoverToCenter();
      if (Math.abs(deltaX) > 12 || Math.abs(deltaY) > 12) return;
      const now = Date.now();
      if (now - lastTapRef.current < 320) {
        lastTapRef.current = 0;
        setBurst((n) => n + 1);
        if (track && !isLiked && !togglingRef.current) {
          togglingRef.current = true;
          likeMutation.mutate(track.id, { onSettled: () => (togglingRef.current = false) });
        }
        return;
      }
      lastTapRef.current = now;
    },
    [track, previousTrack, nextTrack, isLiked, likeMutation, isMobile, coverDragX, returnCoverToCenter],
  );

  const { t } = useTranslation();

  const horizontal = layout === "horizontal" && !isMobile;
  const S = isMobile
    ? "min(80cqw, 40dvh, 336px)"
    : horizontal ? "min(28dvh, 26vw, 340px)" : "min(calc(100cqw - 44px), 54dvh, 460px)";
  const iconButtonClass = "inline-flex size-11 items-center justify-center text-white opacity-70 transition-all duration-150 ease-out hover:opacity-100 active:scale-[0.94] shrink-0 border-none bg-transparent cursor-pointer";
  const coverOccurrences = new Map<string, number>();
  const likeButton = (
    <button
      type="button"
      aria-label={isLiked ? t("common.unlike") : t("common.like")}
      aria-pressed={isLiked}
      disabled={!track}
      className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-[12px] border-0 bg-white/15 text-white transition hover:bg-white/25 active:scale-95 disabled:opacity-40"
      onClick={handleLikeToggle}
    >
      {isLiked ? <CheckLine size={20} /> : <HeartLine size={20} />}
    </button>
  );

  return (
    <motion.div
      layout
      transition={{ layout: { duration: 0.55, ease: [0.22, 1, 0.36, 1] } }}
      className={horizontal ? "flex w-max max-w-full flex-row items-center justify-center gap-[clamp(24px,4vw,56px)]" : "flex flex-col"}
    >
      {/* Artwork: grows with the window */}
      <div
        style={{ width: S, height: S, touchAction: "pan-y" }}
        className={`group/cover relative shrink-0 ${isMobile ? "overflow-visible" : "overflow-hidden rounded-2xl bg-black/20 shadow-[0_24px_80px_rgba(0,0,0,0.45)]"} ${
          coverUrl && !isCoverLoaded && !isMobile ? "animate-pulse" : ""
        }`}
        data-player-artwork
        data-no-sheet-drag
        onPointerDown={onCoverPointerDown}
        onPointerMove={event => {
          const start = coverPointerStartRef.current;
          if (!isMobile || start?.id !== event.pointerId) return;
          const dx = event.clientX - start.x, dy = event.clientY - start.y;
          if (!start.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
            start.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? "x" : "y";
            if (start.axis === "x") setArtworkInteracting(true);
          }
          if (start.axis !== "x") return;
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
          event.stopPropagation();
          coverDragX.set(dx);
        }}
        onPointerCancel={event => {
          if (coverPointerStartRef.current?.id !== event.pointerId) return;
          setArtworkInteracting(false);
          coverPointerStartRef.current = null;
          returnCoverToCenter();
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          onCoverTap(event);
        }}
      >
        <motion.div className="absolute inset-0" style={isMobile ? { x: coverDragX, willChange: "transform" } : undefined}>
          {[
            { item: previousTrack, offset: -1, scale: previousCoverScale },
            { item: track, offset: 0, scale: currentCoverScale },
            { item: nextTrack, offset: 1, scale: nextCoverScale },
          ].map(({ item, offset, scale }) => {
            const centered = offset === 0;
            if (!centered && (!isMobile || !item)) return null;
            const coverKey = JSON.stringify([item?.id, item?.coverUrl]);
            const occurrence = coverOccurrences.get(coverKey) ?? 0;
            coverOccurrences.set(coverKey, occurrence + 1);
            return <motion.div
              key={`${coverKey}:${occurrence}`}
              aria-hidden={centered ? undefined : true}
              className={`absolute inset-y-0 w-full overflow-hidden rounded-2xl bg-black/20 ${!centered ? "pointer-events-none" : ""} ${isMobile ? "shadow-[0_8px_24px_rgba(0,0,0,0.25)]" : ""}`}
              style={{
                left: centered ? 0 : `calc(${offset * 100}% + ${offset * COVER_GAP}px)`,
                scale: isMobile ? scale : undefined,
                transformOrigin: centered ? "50% 50%" : `${offset < 0 ? "100%" : "0%"} 50%`,
              }}
            >
              {item?.coverUrl ? <CoverImage src={item.coverUrl} alt={centered ? trackTitle : ""} fill sizes="460px" priority={centered} unoptimized className="object-cover" draggable={false} />
                : <div className="flex h-full w-full items-center justify-center bg-white/5 text-white/40"><Music2Fill size={64} /></div>}
            </motion.div>;
          })}
        </motion.div>
        {/* double-tap burst (phones) */}
        <AnimatePresence>
          {burst > 0 && (
            <motion.div
              key={burst}
              initial={{ scale: 0.4, opacity: 0 }}
              animate={{ scale: [0.4, 1.15, 1], opacity: [0, 1, 1, 0] }}
              transition={{ duration: 0.9, times: [0, 0.35, 0.6, 1], ease: "easeOut" }}
              onAnimationComplete={() => setBurst(0)}
              className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center text-[#ff3b5c] drop-shadow-[0_4px_24px_rgba(0,0,0,0.45)]"
            >
              <HeartFill size={110} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <motion.div layout transition={{ layout: { duration: 0.55, ease: [0.22, 1, 0.36, 1] } }} className={`flex min-w-0 flex-col items-center ${horizontal ? "shrink-0" : "mt-6"}`} style={horizontal ? { width: "min(46vw, 544px)" } : undefined}>
      {/* Track info */}
      <div style={{ width: horizontal ? "100%" : S }} className="flex min-w-0 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-[2px] text-left">
          <p
            className="m-0 text-[22px] leading-[1.2] font-[650] text-white flex items-center gap-[6px] max-w-full"
            style={{ letterSpacing: "-0.03em" }}
          >
            <span className="min-w-0 truncate">{trackTitle}</span>
          </p>
          <p className="m-0 mt-[2px] flex items-center gap-[5px] text-[15px] text-white/65 leading-snug max-w-full overflow-hidden">
            <ArtistAvatars name={trackArtists} artistId={track?.artistId} artistList={track?.artistList} />
            <ArtistLink
              name={trackArtists}
              artistId={track?.artistId}
              artistList={track?.artistList}
              trackId={track?.id}
              onNavigate={() => {
                if (location.pathname !== "/player") {
                  onClose?.();
                }
              }}
              className="text-white/60"
            />
            {track?.explicit && (
              <ExplicitBadge className="!bg-white/60 !text-black !pb-0 !leading-none shrink-0" />
            )}
          </p>
        </div>
        {track && likeButton}
      </div>

      {/* Timeline (Compact, with smooth spring pill, no thumb) */}
      <PlaybackTimeline width={horizontal ? "100%" : S} />

      {/* Primary Playback Controls */}
      <div className={`flex items-center ${isMobile ? "gap-[clamp(5px,2.5cqw,15px)]" : "gap-[clamp(2px,1.5cqw,10px)]"}`}>
        <button
          type="button"
          aria-label={player.shuffle ? t("player.shuffle_on") : t("player.shuffle_off")}
          onClick={() => playerEngine.setShuffle(!player.shuffle)}
          className={`${iconButtonClass} ${
            player.shuffle ? "!text-white !opacity-100" : "!text-white/40"
          }`}
        >
          <Shuffle size={isMobile ? 24 : 26} weight="Outline" />
        </button>

        <button
          type="button"
          aria-label={t("player.previous")}
          onClick={() => void playerEngine.skipPrevious()}
          className={iconButtonClass}
        >
          <SkipPrevious size={isMobile ? 30 : 34} weight="Bold" />
        </button>

        <button
          type="button"
          aria-label={player.status === "playing" ? t("common.pause") : t("common.play")}
          onClick={() => void playerEngine.togglePlayPause()}
          className="inline-flex size-14 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-white transition hover:scale-110 active:scale-95"
        >
          <span className={`flex ${isMobile ? "scale-[1.6]" : "scale-[1.75]"}`}>
            <PlayPauseIcon status={player.status} />
          </span>
        </button>

        <button
          type="button"
          aria-label={t("player.next")}
          onClick={() => void playerEngine.skipNext()}
          className={iconButtonClass}
        >
          <SkipNext size={isMobile ? 30 : 34} weight="Bold" />
        </button>

        <button
          type="button"
          aria-label={t("player.repeat")}
          onClick={() =>
            playerEngine.setRepeat(
              // radio has no repeat-all: it refills instead of looping
              nextRepeatMode(player.repeat, isRadioContext(player.playbackContext)),
            )
          }
          className={`${iconButtonClass} ${
            player.repeat !== "off" ? "!text-white !opacity-100" : "!text-white/40"
          }`}
        >
          {player.repeat === "one" ? (
            <RepeatOne size={isMobile ? 24 : 26} />
          ) : (
            <Repeat size={isMobile ? 24 : 26} />
          )}
        </button>

      </div>

      {!isMobile && !horizontal && (
        <VolumePicker size="md" showThumb={false} trackClassName="!h-[6px]" fillColor="#fff"
          iconClassName="text-white/80 outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/70"
          style={{ width: `min(204px, calc(${S} * 0.6))` }} />
      )}
      {horizontal && <div className="mt-5 flex w-full justify-center"><VolumePicker size="sm" showThumb={false} trackClassName="!h-[6px]" fillColor="#fff" style={{ width: "60%" }} /></div>}
      </motion.div>
    </motion.div>
  );
});

export default PlayerUiElements;
