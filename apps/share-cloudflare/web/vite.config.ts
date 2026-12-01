import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import tailwindcss from "@tailwindcss/vite";
import { createThemeBootstrapScript, themeRuntimeConfig } from "@tau/themes";
import { SHARE_THEME_CONFIG } from "./src/theme-config";

const root = fileURLToPath(new URL(".", import.meta.url));
const THEME_BOOT = "theme-boot.js";

/** 首帧明暗脚本作为同源外链文件，页面的 script-src 不需要放开内联脚本。 */
function themeBootstrap(): Plugin {
  const source = createThemeBootstrapScript(themeRuntimeConfig(SHARE_THEME_CONFIG));
  return {
    name: "share-theme-bootstrap",
    transformIndexHtml: () => [
      { tag: "script", attrs: { src: `/${THEME_BOOT}` }, injectTo: "head-prepend" },
    ],
    configureServer(server) {
      server.middlewares.use(`/${THEME_BOOT}`, (_request, response) => {
        response.setHeader("Content-Type", "text/javascript");
        response.end(source);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: THEME_BOOT, source });
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, root, "VITE_");
  // 模拟数据只服务本地开发，构建产物必须直连分享服务
  if (command === "build" && env.VITE_MOCK_API === "true") {
    throw new Error("构建禁止启用 VITE_MOCK_API=true：模拟模式只用于 dev:web");
  }
  return {
    root,
    envDir: root,
    base: "/",
    plugins: [themeBootstrap(), react(), tailwindcss()],
    resolve: {
      dedupe: [
        "react",
        "react-dom",
        "slate",
        "slate-dom",
        "slate-react",
        "slate-history",
        "react-dnd",
        "react-dnd-html5-backend",
      ],
    },
    server: {
      port: 5175,
      proxy: { "/api": { target: "http://localhost:8787", changeOrigin: false } },
    },
    build: {
      target: ["chrome107", "edge107", "firefox104", "safari16"],
      outDir: "dist",
      emptyOutDir: true,
    },
  };
});
