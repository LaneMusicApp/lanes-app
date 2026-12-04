import { memo } from "react";
import { useIsMobile } from "@/shared/hooks/useIsMobile";
import EntitySidebar from "./EntitySidebar";

const TITLE_WIDTHS = ["w-[42%]", "w-[34%]", "w-[50%]", "w-[28%]", "w-[46%]", "w-[38%]"];
const ARTIST_WIDTHS = ["w-[24%]", "w-[18%]", "w-[28%]", "w-[22%]", "w-[32%]", "w-[20%]"];

function TrackListPageSkeleton({ isAlbum = false, mixSidebar = false, library = false, grid = false }: {
  isAlbum?: boolean;
  mixSidebar?: boolean;
  library?: boolean;
  grid?: boolean;
}) {
  const isMobile = useIsMobile();
  const sidebar = mixSidebar && !isMobile;
  const action = <div className="skeleton-shimmer h-9 w-[125px] rounded-lg" />;
  const controls = (
    <div className="flex items-center justify-center gap-2">
      {Array.from({ length: isMobile ? 3 : 4 }, (_, index) => (
        <div key={index} className="skeleton-shimmer size-9 rounded-lg" />
      ))}
    </div>
  );
  return (
    <div aria-busy="true" className={`pointer-events-none flex h-full w-full overflow-hidden select-none ${isMobile
      ? "flex-col gap-1 px-[14px]"
      : sidebar ? "gap-6 px-4 pt-[56px]" : "flex-col px-4"}`}>
      <div className={sidebar ? "w-[280px] shrink-0" : `w-full shrink-0 ${isMobile ? "pb-2 pt-[56px]" : library ? "pb-1" : "pb-4 pt-[56px]"}`}>
        <div className={isMobile && !library ? "mx-auto max-w-[320px]" : undefined}>
          <EntitySidebar
            layout={sidebar ? "sidebar" : "hero"}
            stretchMobile={library}
            cover={<div className="skeleton-shimmer absolute inset-0" />}
            title={<div className={`skeleton-shimmer h-[26px] w-[min(260px,70%)] rounded-md ${isMobile ? "mx-auto" : ""}`} />}
            subtitle={<div className={`skeleton-shimmer h-4 w-[min(180px,55%)] rounded ${isMobile ? "mx-auto" : ""}`} />}
            meta={<div className="skeleton-shimmer h-[26px] w-[135px] rounded-md" />}
            primaryAction={isMobile || sidebar
              ? <div className="skeleton-shimmer h-9 w-full rounded-lg" />
              : <div className="flex items-center gap-2">{action}<div className="skeleton-shimmer h-9 w-[132px] rounded-lg" />{controls}</div>}
            actions={isMobile || sidebar ? controls : undefined}
          />
        </div>
      </div>
      <div className={`min-w-0 flex-1 overflow-hidden ${sidebar ? "" : `rounded-t-[14px] bg-black/[0.03] dark:bg-white/[0.04] px-2 ${library ? "pt-4" : "pt-2"} ${library ? (isMobile ? "" : "mt-2") : isMobile ? "mt-4" : ""}`}`}>
        {grid && !isMobile ? (
          <div className="grid gap-x-4 gap-y-[18px] px-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
            {Array.from({ length: 10 }, (_, index) => (
              <div key={index} className="flex min-w-0 flex-col gap-2">
                <div className="skeleton-shimmer aspect-square w-full rounded-2xl" />
                <div className="skeleton-shimmer h-3.5 w-3/4 rounded" />
              </div>
            ))}
          </div>
        ) : Array.from({ length: isMobile ? 5 : 10 }, (_, index) => (
          <div key={index} className="flex h-16 items-center gap-4 p-2" aria-hidden="true">
            {isAlbum
              ? <div className="flex w-12 shrink-0 justify-center"><div className="skeleton-shimmer h-3.5 w-4 rounded" /></div>
              : <div className="skeleton-shimmer size-12 shrink-0 rounded-[12px]" />}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className={`skeleton-shimmer h-[15px] rounded ${TITLE_WIDTHS[index % TITLE_WIDTHS.length]}`} />
              {!isAlbum && <div className={`skeleton-shimmer h-3 rounded ${ARTIST_WIDTHS[index % ARTIST_WIDTHS.length]}`} />}
            </div>
            <div className="skeleton-shimmer hidden h-3 w-9 rounded md:block" />
            <div className="skeleton-shimmer size-8 shrink-0 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default memo(TrackListPageSkeleton);
