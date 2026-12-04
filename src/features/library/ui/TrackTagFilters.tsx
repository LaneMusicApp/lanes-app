import { useTranslation } from "@/languages";
import { TRACK_TAGS, type TrackTag } from "../services/trackTags";

interface TrackTagFiltersProps {
  activeTag: TrackTag | null;
  counts: ReadonlyMap<TrackTag, number>;
  setActiveTag: (tag: TrackTag | null) => void;
}

export default function TrackTagFilters({ activeTag, counts, setActiveTag }: TrackTagFiltersProps) {
  const { t } = useTranslation();

  return (
    <div
      className="flex snap-x snap-mandatory scroll-px-2 gap-1.5 overflow-x-auto overscroll-x-contain px-2 pt-2 pb-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={{ fontFamily: "var(--font-inter), sans-serif" }}
    >
      {[null, ...TRACK_TAGS].map(tag => {
        const selected = activeTag === tag;
        const count = tag ? (counts.get(tag) ?? 0) : 0;
        return (
          <button
            key={tag ?? "all"}
            type="button"
            onClick={() => setActiveTag(tag)}
            disabled={tag !== null && count === 0}
            aria-pressed={selected}
            className={`inline-flex h-[30px] shrink-0 snap-start cursor-pointer items-center gap-1.5 rounded-[10px] border-0 px-[13px] text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-text-primary disabled:cursor-not-allowed disabled:opacity-55 ${
              selected ? "bg-text-primary text-bg-primary" : "bg-border-alpha-14 text-text-secondary hover:bg-border-alpha-22 hover:text-text-primary"
            }`}
          >
            {tag ? t(`tags.${tag}`) : t("common.all")}
            {tag && <span className={`tabular-nums ${selected ? "opacity-60" : "text-text-tertiary"}`}>{count}</span>}
          </button>
        );
      })}
    </div>
  );
}
