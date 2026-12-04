import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { coverSwipeIntent } from "./coverSwipe";

/** Slide only the text layer; the player shell stays still. */
export default function MiniPlayerTrackInfo({ trackId, children, previous, next, onSwipe }: {
  trackId: string;
  children: ReactNode;
  previous?: ReactNode;
  next?: ReactNode;
  onSwipe: (direction: "next" | "previous") => void;
}) {
  const text = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number; trackId: string; horizontal: boolean } | null>(null);
  const suppressClick = useRef(false);
  const animation = useRef<Animation | null>(null);
  const pendingSlide = useRef<{ side: -1 | 1; width: number; contents: ReactNode; expiresAt: number } | null>(null);
  const [outgoing, setOutgoing] = useState<{ side: -1 | 1; contents: ReactNode } | null>(null);

  const reset = (smooth = true, from = text.current?.style.transform || "translateX(0px)") => {
    const element = text.current;
    if (!element) return;
    animation.current?.cancel();
    animation.current = null;
    element.style.transform = "translateX(0px)";
    if (smooth && from !== element.style.transform && element.animate) {
      animation.current = element.animate([{ transform: from }, { transform: "translateX(0px)" }], { duration: 200, easing: "cubic-bezier(.22,1,.36,1)" });
      void animation.current.finished.catch(() => {});
    }
    return animation.current;
  };
  useLayoutEffect(() => {
    if (gesture.current && gesture.current.trackId !== trackId) {
      suppressClick.current = true;
      gesture.current = null;
    }
    const slide = pendingSlide.current;
    pendingSlide.current = null;
    const element = text.current;
    if (!slide || !element?.animate || performance.now() > slide.expiresAt) {
      reset(false);
      setOutgoing(null);
      return;
    }

    // Continue from the visible position of the preview, even if the old text was settling back.
    const transform = getComputedStyle(element).transform;
    const offset = transform.startsWith("matrix") && typeof DOMMatrixReadOnly !== "undefined" ? new DOMMatrixReadOnly(transform).m41 : 0;
    const transition = reset(true, `translateX(${slide.side * slide.width + offset}px)`);
    setOutgoing({ side: slide.side === 1 ? -1 : 1, contents: slide.contents });
    void transition?.finished.then(() => {
      if (animation.current === transition) setOutgoing(null);
    }, () => {});
  }, [trackId]);
  useLayoutEffect(() => () => {
    animation.current?.cancel();
  }, []);

  const left = outgoing?.side === -1 ? outgoing.contents : previous;
  const right = outgoing?.side === 1 ? outgoing.contents : next;

  return (
    <div
      data-mini-track-swipe
      className="min-w-0 flex-1 select-none overflow-hidden"
      style={{ touchAction: "pan-y" }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        pendingSlide.current = null;
        setOutgoing(null);
        reset(false);
        suppressClick.current = false;
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, trackId, horizontal: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = gesture.current;
        if (!start || start.id !== event.pointerId || !text.current) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (Math.hypot(dx, dy) > 8) suppressClick.current = true;
        if (!start.horizontal && Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) { gesture.current = null; reset(); return; }
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.25) start.horizontal = true;
        if (start.horizontal) {
          const width = event.currentTarget.clientWidth || 160;
          const preview = dx < 0 ? next : previous;
          const limit = preview ? width / 2 : Math.min(width / 4, 12);
          const offset = preview ? dx : dx / 4;
          text.current.style.transform = `translateX(${Math.max(-limit, Math.min(limit, offset))}px)`;
        }
      }}
      onPointerUp={(event) => {
        const start = gesture.current;
        if (!start || start.id !== event.pointerId) return;
        gesture.current = null;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (Math.hypot(dx, dy) > 8) suppressClick.current = true;
        const direction = coverSwipeIntent(dx, dy);
        if (!direction) { reset(); return; }
        pendingSlide.current = {
          side: direction === "next" ? 1 : -1,
          width: event.currentTarget.clientWidth || 160,
          contents: children,
          expiresAt: performance.now() + 2_000,
        };
        // If playback doesn't switch immediately, settle the current title back into place.
        reset();
        onSwipe(direction);
      }}
      onPointerCancel={() => { gesture.current = null; suppressClick.current = true; reset(); }}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget && gesture.current?.id === event.pointerId) {
          gesture.current = null;
          reset();
        }
      }}
      onClickCapture={(event) => {
        if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); }
      }}
    >
      <div ref={text} className="relative will-change-transform">
        {left && <div aria-hidden className="absolute inset-y-0 -left-full w-full">{left}</div>}
        {children}
        {right && <div aria-hidden className="absolute inset-y-0 left-full w-full">{right}</div>}
      </div>
    </div>
  );
}
