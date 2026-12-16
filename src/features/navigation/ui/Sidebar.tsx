import { memo } from "react";
import { LuChevronLeft, LuChevronRight } from "react-icons/lu";
import { Link, useLocation } from "react-router-dom";
import { navSectionOf, sidebarNavItems } from "../data/navigation";
import logo from "@/assets/logo.svg?inline";
import { useTranslation } from "@/languages";
import { useTheme } from "next-themes";
import { useModalStore } from "@/features/library";
import { useCustomizationStore, getBlockStyle } from "@/features/settings";
import { Tooltip } from "@/shared/ui";
import SidebarPins from "./SidebarPins";
interface SidebarProps {
  searchOpen: boolean;
  onSearchToggle: () => void;
  isEdgeToEdge?: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  hasMacWindowControls?: boolean;
}

function Sidebar({ searchOpen, onSearchToggle, isEdgeToEdge = false, expanded, onToggleExpanded, hasMacWindowControls }: SidebarProps) {
  const { pathname, search } = useLocation();
  const { t } = useTranslation();
  const settingsOpen = useModalStore((state) => state.settingsOpen);
  const toggleSettings = useModalStore((state) => state.toggleSettings);
  const toggleLabel = t(expanded ? "common.sidebar.collapse" : "common.sidebar.expand");
  const rowWrapperClass = "w-full min-w-0";
  const slotClass = "group flex h-9 w-full min-w-0 shrink-0 cursor-pointer items-center gap-3 overflow-hidden rounded-lg border-0 bg-transparent pl-[5px] pr-2 text-text-primary hover:bg-border-alpha-14 active:scale-[0.96] transition-transform duration-100";

  const section = navSectionOf(pathname, search);
  const isItemActive = (id: string, href?: string) => {
    if (id === "search") {
      return searchOpen;
    }
    if (id === "settings") {
      return settingsOpen;
    }
    return href ? section === id : false;
  };

  const renderNavItems = () =>
    sidebarNavItems
      .filter((item) => item.id !== "settings")
      .map((item) => {
        const active = isItemActive(item.id, item.href);
        const Icon = item.Icon;
        const tooltipLabel = item.id === "liked"
          ? (t("library.liked_songs") || t(`common.sidebar.${item.id}`) || item.label)
          : (t(`common.sidebar.${item.id}`) || item.label);
        const content = (
          <>
            <Icon
              size={26}
              className={`shrink-0 transition-opacity duration-150 ${active ? "opacity-100" : "opacity-55 group-hover:opacity-90"}`}
            />
            <span aria-hidden="true" className="lane-sidebar-caption truncate text-[13px] font-medium">{tooltipLabel}</span>
          </>
        );

        return (
          <Tooltip key={item.id} content={tooltipLabel} side="right" sideOffset={12} wrapperClassName={rowWrapperClass}>
            {item.id === "search" ? (
              <button
                type="button"
                aria-label={tooltipLabel}
                aria-pressed={searchOpen}
                onClick={onSearchToggle}
                className={slotClass}
              >
                {content}
              </button>
            ) : (
              <Link
                to={item.href!}
                aria-label={tooltipLabel}
                aria-current={active ? "page" : undefined}
                className={slotClass}
              >
                {content}
              </Link>
            )}
          </Tooltip>
        );
      });

  const renderSettingsButton = () => {
    const settingsItem = sidebarNavItems.find((item) => item.id === "settings");
    if (!settingsItem) return null;
    const Icon = settingsItem.Icon;
    const tooltipLabel = t("common.sidebar.settings") || settingsItem.label;
    return (
      <Tooltip
        content={tooltipLabel}
        side="right"
        sideOffset={12}
        wrapperClassName={rowWrapperClass}
      >
        <button
          type="button"
          aria-label={tooltipLabel}
          aria-pressed={settingsOpen}
          onClick={toggleSettings}
          className={slotClass}
        >
          <Icon
            size={26}
            className={`shrink-0 transition-opacity duration-150 ease-out ${
              settingsOpen ? "opacity-100" : "opacity-55 group-hover:opacity-90"
            }`}
          />
          <span aria-hidden="true" className="lane-sidebar-caption truncate text-[13px] font-medium">{tooltipLabel}</span>
        </button>
      </Tooltip>
    );
  };

  const { resolvedTheme } = useTheme();
  const isDark =
    resolvedTheme
      ? resolvedTheme === "dark"
      : typeof document !== "undefined" &&
        (document.documentElement.getAttribute("data-theme") === "dark" ||
          (!document.documentElement.getAttribute("data-theme") &&
            window.matchMedia?.("(prefers-color-scheme: dark)")?.matches));
  const backgroundImage = useCustomizationStore((state) => state.backgroundImage);
  const sidebarConfig = useCustomizationStore((state) => state.sidebar);
  const hasCustomBg = Boolean(backgroundImage && isDark);
  const sidebarStyle = getBlockStyle(sidebarConfig, isDark, hasCustomBg);

  return (
      <div
        data-liquid-glass="sidebar"
        data-sidebar-expanded={expanded ? "" : undefined}
        data-keep-keyboard-focus
        className={`h-full w-full ${
          isEdgeToEdge ? "rounded-l-none" : "rounded-l-xl"
        } rounded-r-sm ${
          hasCustomBg || expanded ? "" : "bg-bg-primary"
        } flex flex-col overflow-hidden`}
        style={sidebarStyle}
      >
         <div className={`flex items-center px-[11px] pb-[16px] shrink-0 ${hasMacWindowControls ? "pt-[34px]" : "pt-[16px]"}`}>
          <Tooltip content={toggleLabel} side="right" sideOffset={12} wrapperClassName={rowWrapperClass}>
            <button
              type="button"
              aria-label={toggleLabel}
              aria-expanded={expanded}
              onClick={onToggleExpanded}
               className="group relative flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent py-0 pl-px pr-2 text-text-primary hover:bg-border-alpha-14"
            >
              <img
                src={logo}
                alt=""
                width={34}
                height={34}
                className="theme-logo size-[34px] min-w-[34px] shrink-0"
                draggable={false}
              />
               <span aria-hidden="true" className="lane-sidebar-caption min-w-0 truncate text-[14px] font-semibold">Oryva</span>
               <span className="lane-sidebar-caption ml-auto shrink-0" aria-hidden="true"><LuChevronLeft size={13} className="opacity-60" /></span>
               {!expanded && <LuChevronRight size={11} aria-hidden className="absolute -right-[8px] opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-60" />}
            </button>
          </Tooltip>
        </div>

         <nav className="relative shrink-0 flex flex-col items-center gap-[12px] px-[11px] py-[12px]">
          {renderNavItems()}
        </nav>

        {/* pinned playlists / artists, under a line, filling the space down to settings */}
        <div className="flex min-h-0 flex-1 flex-col items-center">
          <SidebarPins />
        </div>

         <div className="px-[11px] py-[16px] shrink-0 flex items-center">
          {renderSettingsButton()}
        </div>
      </div>
  );
}

export default memo(Sidebar);
