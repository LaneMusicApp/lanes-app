import { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeftLine } from "@mingcute/react";
import { useTranslation } from "@/languages";
import { useIsContentTransparent } from "@/features/settings/store/customizationStore";
import { useIsMobile } from "@/shared/hooks/useIsMobile";

export interface StickyHeaderProps {
  isScrolled: boolean;
  title?: string;
  thumbnail?: ReactNode;
  showBack?: boolean;
  onBack?: () => void;
  rightContent?: ReactNode;
  fallbackBackRoute?: string;
  className?: string;
  desktopBackdrop?: boolean;
  matchDesktopBackdrop?: boolean;
  centerMetadata?: boolean;
  plainMetadata?: boolean;
  backButtonSurface?: boolean;
  frostedBackButton?: boolean;
}

export function StickyHeader({
  isScrolled,
  title,
  thumbnail,
  showBack = true,
  onBack,
  rightContent,
  fallbackBackRoute = "/library",
  className = "",
  desktopBackdrop = false,
  matchDesktopBackdrop = false,
  centerMetadata = false,
  plainMetadata = false,
  backButtonSurface = false,
  frostedBackButton = false,
}: StickyHeaderProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const hasCustomBg = useIsContentTransparent();
  const isMobile = useIsMobile();

  const handleBack = () => {
    if (onBack) {
      onBack();
    } else if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(fallbackBackRoute);
    }
  };

  const hasMetadata = Boolean(thumbnail || title);
  const compactBack = isMobile && centerMetadata;
  const metadataPosition = centerMetadata
    ? `absolute inset-y-0 my-auto left-1/2 -translate-x-1/2 ${isMobile ? "max-w-[calc(100%-112px)]" : "max-w-[calc(100%-256px)]"}`
    : `pl-[4px] pr-[12px] ${isMobile ? "max-w-[calc(100vw-130px)]" : "max-w-[calc(100vw-360px)]"}`;
  // Balance the 24px thumbnail and 8px gap so the title itself is centered.
  const metadataPadding = centerMetadata && thumbnail && title ? "pe-[32px]" : "";
  const showBackdrop = desktopBackdrop && isScrolled;
  const backdropStyle = {
    transition: "background-color 0.25s ease, backdrop-filter 0.25s ease",
    backgroundColor: showBackdrop ? "color-mix(in srgb, var(--bg-primary, #0d0d10) 62%, transparent)" : "transparent",
    backdropFilter: showBackdrop ? "blur(24px) saturate(1.5)" : "none",
    WebkitBackdropFilter: showBackdrop ? "blur(24px) saturate(1.5)" : "none",
  };

  return (
    <div
      className={`sticky z-20 w-full pointer-events-none select-none ${isMobile ? "lane-sticky-header" : "top-0"} ${className}`}
      data-frost={isMobile && isScrolled && !matchDesktopBackdrop ? "true" : undefined}
      style={
        isMobile
          ? {
              // Extend the bar above the scroller's safe-area padding.
              top: "calc(-1 * var(--lane-safe-top, 0px))",
              marginTop: "calc(-1 * var(--lane-safe-top, 0px))",
              height: "calc(56px + var(--lane-safe-top, 0px))",
              marginBottom: "calc(-56px - var(--lane-safe-top, 0px))",
              paddingTop: "var(--lane-safe-top, 0px)",
              ...(matchDesktopBackdrop ? backdropStyle : {}),
            }
        : {
            height: "56px",
            marginBottom: "-56px",
            ...backdropStyle,
          }
      }
      data-window-drag
    >
      <div className={`relative flex items-center justify-between ${isMobile ? "px-[12px]" : "px-[32px]"} h-[56px] min-w-0`}>
        <div className="flex items-center gap-[8px] min-w-0">
          {showBack && (
            <button
              type="button"
              onClick={handleBack}
              aria-label={t("common.back")}
              data-no-tooltip="true"
              data-no-window-drag
               data-transparent-back-button={compactBack || !backButtonSurface || undefined}
              className={`group inline-flex h-[32px] shrink-0 items-center gap-[6px] rounded-md px-[10px] active:scale-[0.94] transition-all cursor-pointer select-none pointer-events-auto text-[13px] font-[500] text-text-primary border-0 !border-none ${
                  compactBack
                   ? "w-[36px] justify-center !bg-transparent !px-0"
                   : frostedBackButton
                  ? "bg-bg-primary/20 backdrop-blur-2xl backdrop-saturate-150 hover:bg-bg-primary/35"
                  : backButtonSurface
                  ? hasCustomBg ? "apple-glass-pill !border-none" : "bg-bg-panel/85 backdrop-blur-xl hover:bg-bg-panel"
                  : "!bg-transparent !backdrop-blur-none !shadow-none hover:!bg-transparent active:!bg-transparent"
              }`}
              style={{ fontFamily: "var(--font-inter), sans-serif" }}
            >
              <ArrowLeftLine
                size={16}
                className="transition-transform duration-150 group-hover:-translate-x-0.5"
              />
              {!compactBack && <span className="relative -left-[1.5px] top-[1px]">{t("common.back")}</span>}
            </button>
          )}

          {hasMetadata && (
            <div
              data-no-window-drag
              className={`inline-flex items-center gap-[8px] h-[32px] rounded-md min-w-0 ${metadataPosition} ${metadataPadding} select-none transition-all duration-200 ease-out ${
                plainMetadata
                  ? "bg-transparent text-text-primary"
                  : hasCustomBg
                    ? "apple-glass-pill"
                    : "bg-bg-panel/85 backdrop-blur-xl text-text-primary"
              } ${
                isScrolled
                  ? `opacity-100 scale-100 pointer-events-auto ${centerMetadata ? "" : "translate-x-0"}`
                  : `opacity-0 scale-95 pointer-events-none ${centerMetadata ? "" : "-translate-x-2.5"}`
              }`}
            >
              {thumbnail}

              {title && (
                <span
                  className="text-[13px] font-[600] tracking-[-0.01em] text-text-primary truncate"
                  style={{
                    fontFamily: "var(--font-inter), sans-serif",
                  }}
                >
                  {title}
                </span>
              )}
            </div>
          )}
        </div>

        {rightContent && (
          <div className="flex items-center gap-[8px] pointer-events-auto" data-no-window-drag>
            {rightContent}
          </div>
        )}
      </div>
    </div>
  );
}

export default StickyHeader;
