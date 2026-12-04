import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/languages";
import { queryCache } from "@/shared/cache/queryCache";
import { innertubeCatalog } from "@/shared/media/innertube/innertubeCatalog";

export default function ArtistTrackPlayCount({ id, plays }: { id: string; plays?: number }) {
  const { t, locale } = useTranslation();
  const ref = useRef<HTMLSpanElement>(null);
  const cacheKey = `track:plays:${id}`;
  const [fetched, setFetched] = useState(() => queryCache.get<number>(cacheKey));

  useEffect(() => {
    if (plays !== undefined || fetched !== undefined || !/^(?:yt:)?[\w-]{11}$/.test(id)) return;
    const controller = new AbortController();
    const load = () => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      void innertubeCatalog.getTrackPlayCount(id, signal).then(count => {
        if (signal.aborted || count === undefined) return;
        queryCache.set(cacheKey, count);
        setFetched(count);
      }).catch(() => undefined);
    };
    if (typeof IntersectionObserver === "undefined") {
      load();
      return () => controller.abort();
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    });
    if (ref.current) observer.observe(ref.current);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [cacheKey, fetched, id, plays]);

  const count = plays ?? fetched;
  if (count === undefined) return <span ref={ref} className="shrink-0" aria-hidden="true">—</span>;
  const label = count === 1 ? "home.chartPlay" : "home.chartPlays";
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  return (
    <span className="shrink-0" data-tooltip={t(label, { plays: count.toLocaleString(locale) })}>
      {t(label, { plays: compact.format(count) })}
    </span>
  );
}
