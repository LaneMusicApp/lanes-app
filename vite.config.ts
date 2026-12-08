import { lyricsBridge } from "./dev/lyricsBridge";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import electron from "vite-plugin-electron/simple";
import path from "path";
import { createHash } from "node:crypto";
import pkg from "./package.json" with { type: "json" };

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const devSigningSecret = loadEnv(mode, process.cwd(), "LINER_").LINER_DEV_SIGNING_SECRET;
    if (devSigningSecret) process.env.LINER_DEV_SIGNING_SECRET = devSigningSecret;
  }

  // Same trusted endpoints as the renderer, fixed at build time (not IPC input).
  const authEnv = loadEnv(mode, process.cwd(), "VITE_");
  const secureApi = (raw: string | undefined, fallback: string) => {
    const value = raw?.trim().replace(/\/+$/, "");
    if (!value) return fallback;
    try {
      const url = new URL(value);
      if (url.username || url.password || url.search || url.hash) return fallback;
      if (url.protocol === "https:" || (command === "serve" && url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return value;
    } catch {}
    return fallback;
  };
  const authApiBases = {
    liner: secureApi(authEnv.VITE_API_URL === "https://api.tryliner.fun" ? undefined : authEnv.VITE_API_URL, "https://lane-app.site"),
    hyprr: secureApi(authEnv.VITE_NEW_ACCOUNT_API_URL, "https://lane-account-api.nidenseekn.workers.dev"),
  };

  // Capacitor packages the renderer without Electron.
  const mobile = ["android", "ios"].includes(process.env.LANE_TARGET ?? "");
  const securityTest = mode === "security-test";
  const electronBuild = securityTest
    ? { outDir: ".lane-security-build/dist-electron", emptyOutDir: true }
    : {};

  return {
  base: mobile ? "./" : undefined,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    lyricsBridge(),
    react(),
    tailwindcss(),
    !mobile && {
      name: "lane-renderer-csp",
      transformIndexHtml: {
        order: "post",
        handler(html) {
          // Authorize the theme bootstrap and Vite's inline React preamble by content.
          const hashes = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
            .filter(([, code]) => code.trim())
            .map(([, code]) => `'sha256-${createHash("sha256").update(code.replace(/\r\n?/g, "\n")).digest("base64")}'`);
          const loopback = "http://localhost:* http://127.0.0.1:*";
          const devSockets = command === "serve" ? " ws://localhost:* ws://127.0.0.1:*" : "";
          const policy = [
            "default-src 'self'",
            `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(" ")}`,
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' data: https://fonts.gstatic.com",
            `connect-src 'self' https: wss: blob: data: ${loopback}${devSockets}`,
            `img-src 'self' https: blob: data: ${loopback}`,
            `media-src 'self' https: blob: data: ${loopback}`,
            `frame-src 'self' https: ${loopback}`,
            "object-src 'none'",
            "base-uri 'none'",
          ].join("; ");
          // Place it ahead of the Vite preamble, which is injected at the head's start.
          return html.replace(/<head>/i, `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
        },
      },
    },
    !mobile && electron({
      main: {
        entry: "electron/main.ts",
        vite: {
          define: { __LANE_SECURITY_TEST__: JSON.stringify(securityTest), __LANE_AUTH_API_BASES__: JSON.stringify(authApiBases) },
          build: electronBuild,
        },
      },
      preload: {
        input: "electron/preload.ts",
        vite: {
          define: { __LANE_SECURITY_TEST__: JSON.stringify(securityTest) },
          build: {
            ...electronBuild,
            // Main and preload share the directory; do not erase either output.
            ...(securityTest ? { emptyOutDir: false } : {}),
            rollupOptions: {
              output: {
                format: "cjs",
                entryFileNames: "preload.cjs",
              },
            },
          },
        },
      },
    }),
  ],
  clearScreen: false,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      "next/navigation": path.resolve(import.meta.dirname, "./src/lib/navigation.tsx"),
      "next/link": path.resolve(import.meta.dirname, "./src/lib/navigation.tsx"),
      "next/image": path.resolve(import.meta.dirname, "./src/components/ui/AppImage.tsx"),
    },
  },
  server: {
    // Public artist artwork lookups in the local browser preview. No account
    // headers or cookies are forwarded to the catalog provider.
    proxy: {
      "^/__lane/charts/[a-z]{2}/(50|100)$": {
        target: "https://rss.marketingtools.apple.com",
        changeOrigin: true,
        secure: true,
        rewrite: (url: string) => url.replace(/^\/__lane\/charts\/([a-z]{2})\/(50|100)$/, "/api/v2/$1/music/most-played/$2/songs.json"),
        configure: (proxy) => proxy.on("proxyReq", request => {
          request.removeHeader("authorization");
          request.removeHeader("cookie");
        }),
      },
      "^/__lane/channel/(browse|navigation/resolve_url)$": {
        target: "https://www.youtube.com",
        changeOrigin: true,
        secure: true,
        rewrite: url => url.replace("/__lane/channel/", "/youtubei/v1/"),
        configure: proxy => proxy.on("proxyReq", request => {
          request.removeHeader("cookie");
          request.removeHeader("authorization");
          request.setHeader("origin", "https://www.youtube.com");
          request.setHeader("x-youtube-client-name", "1");
        }),
      },
      "^/__lane/catalog/(search|browse)$": {
        target: "https://music.youtube.com",
        changeOrigin: true,
        secure: true,
        rewrite: (url: string) => url.replace("/__lane/catalog/", "/youtubei/v1/"),
        configure: (proxy) => {
          proxy.on("proxyReq", (request) => {
            request.removeHeader("cookie");
            request.removeHeader("authorization");
            request.setHeader("origin", "https://music.youtube.com");
            request.setHeader("referer", "https://music.youtube.com/");
            request.setHeader("x-youtube-client-name", "67");
            request.setHeader("x-youtube-client-version", "1.20260911.08.00");
          });
        },
      },
    },
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: securityTest ? ".lane-security-build/dist" : "dist",
    emptyOutDir: true,
  },
  };
});
