import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuthStore } from "../store/authStore";
import { getAuthSession } from "@/shared/api";
import AppFrame from "@/features/navigation/ui/AppFrame";
import { useWindowState } from "@/features/navigation/hooks/useWindowState";
import { prepareWrapped } from "@/features/home/wrapped/wrapped2026";
import { syncYoutubeAuthState } from "@/shared/media/youtube/auth/youtubeAuthSession";

export function AuthLock({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore(state => state.user?.id);
  const initialize = useAuthStore((state) => state.initialize);
  const refreshProfile = useAuthStore((state) => state.refreshProfile);
  // keeps the body's outer padding in step with maximize / fullscreen on every screen,
  // including login and the startup spinner (the app frame mounts its own copy too)
  useWindowState();

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => { if (status === "authenticated" && userId) void prepareWrapped(); }, [status, userId]);

  useEffect(() => {
    if (status !== "authenticated") return;
    let profileAt = -Infinity;
    let youtubeAt = -Infinity;
    const refreshSharedState = () => {
      if (document.visibilityState === "hidden" || navigator.onLine === false) return;
      const now = Date.now();
      // A focus + visibility event commonly arrives together; neither should
      // launch another network round. Profile data tolerates a longer TTL,
      // but keep the shared YouTube session's original 30s reconciliation.
      if (now - profileAt >= 120_000) {
        profileAt = now;
        void refreshProfile();
      }
      if (now - youtubeAt >= 30_000) {
        youtubeAt = now;
        void syncYoutubeAuthState().catch(() => undefined);
      }
    };
    refreshSharedState();
    const interval = window.setInterval(refreshSharedState, 30_000);
    window.addEventListener("focus", refreshSharedState);
    window.addEventListener("online", refreshSharedState);
    document.addEventListener("visibilitychange", refreshSharedState);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshSharedState);
      window.removeEventListener("online", refreshSharedState);
      document.removeEventListener("visibilitychange", refreshSharedState);
    };
  }, [refreshProfile, status]);

  useEffect(() => {
    const syncExpiredSession = () => {
      if (!getAuthSession()) void initialize();
    };
    window.addEventListener("auth:changed", syncExpiredSession);
    return () => window.removeEventListener("auth:changed", syncExpiredSession);
  }, [initialize]);

  useEffect(() => {
    if (status === "anonymous" && pathname !== "/login") {
      navigate("/login", { replace: true });
    }
    if (status === "authenticated" && pathname === "/login") {
      navigate("/", { replace: true });
    }
  }, [pathname, navigate, status]);

  if (
    status === "initializing" ||
    (status === "anonymous" && pathname !== "/login") ||
    (status === "authenticated" && pathname === "/login")
  ) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-bg-primary">
        <span className="h-[22px] w-[22px] animate-spin rounded-full border-2 border-text-tertiary border-t-text-primary" />
      </div>
    );
  }

  return pathname === "/login" ? children : <AppFrame>{children}</AppFrame>;
}

export default AuthLock;
