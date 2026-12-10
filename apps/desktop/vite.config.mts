import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin } from "vite";
import { queryDatabaseWorkerPlugin } from "../../scripts/vite-query-database-worker.mjs";
import react from "@vitejs/plugin-react-swc";
import tailwindcss from "@tailwindcss/vite";
import electron from "vite-plugin-electron/simple";
import fs from "fs-extra";
import { createThemeBootstrapScript } from "@tau/themes";
import { createPerfBuild, perfSymbolsPlugin } from "./scripts/perf-symbols-build.mjs";
import { agentRuntimeWorkerPlugin } from "./scripts/build-agent-runtime-worker.mjs";
import {
  runtimeDependencyExternals,
  mainRendererExternals,
} from "./scripts/runtime-dependency-externals.mjs";

import * as path from "path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 桌面端统一走 `@embedpdf/engine/portable`（内联 worker + 单份 `wasm-inline` 载荷），
 * 屏蔽引擎内部永远不会命中的回退引用，避免 Vite 额外产出 7.5 MB `embedpdf.wasm` 与独立 worker 副本；
 * 主进程侧同时屏蔽 `wasm-inline` 与浏览器 worker 源码，运行时直接复用渲染端产出的同一份 `assets/embedpdf-wasm-inline.js`。
 */
const embedpdfDedupePlugin = (target: "renderer" | "main"): Plugin => ({
  name: `embedpdf-dedupe-${target}`,
  enforce: "pre",
  resolveId(id) {
    if (id === "@embedpdf/engine-runtime-wasm32/wasm-url") {
      return "\0embedpdf-empty-default";
    }
    if (
      target === "main" &&
      (id === "@embedpdf/engine-runtime-wasm32/wasm-inline" ||
        id === "@embedpdf/engine/worker-source" ||
        /embedpdf-worker\.source-/.test(id))
    ) {
      return "\0embedpdf-empty-default";
    }
    return null;
  },
  load(id) {
    if (id === "\0embedpdf-empty-default") {
      return "export default '';";
    }
    return null;
  },
  transform(code, id) {
    if (
      target === "main" &&
      id.includes("@embedpdf/engine-runtime-wasm32") &&
      code.includes('new URL("embedpdf.wasm",import.meta.url)')
    ) {
      return code.replaceAll('new URL("embedpdf.wasm",import.meta.url)', 'new URL("about:blank")');
    }
    if (!id.includes("@embedpdf/engine")) return null;
    if (
      !code.includes("../workers/embedpdf-worker.js") &&
      !code.includes("../workers/encoder-worker.js")
    ) {
      return null;
    }
    return code
      .replaceAll(
        'new URL("../workers/embedpdf-worker.js", import.meta.url)',
        'new URL("about:blank")'
      )
      .replaceAll(
        'new URL("../workers/encoder-worker.js?no-inline", import.meta.url)',
        'new URL("about:blank")'
      );
  },
});

/** 产物级哨兵：主进程侧 chunk 禁含渲染侧动画库特征，防止依赖泄漏再次静默发生 */
const rendererLibGuard = (distDir: string) => ({
  name: "assert-no-renderer-libs",
  writeBundle() {
    const features: [RegExp, string][] = [[/AnimatePresence|useReducedMotion/, "framer-motion"]];
    const offenders: string[] = [];
    const scan = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (/\.[cm]?js$/.test(entry.name)) {
          const code = fs.readFileSync(full, "utf8");
          for (const [pattern, label] of features)
            if (pattern.test(code)) offenders.push(`${path.relative(distDir, full)} 含 ${label}`);
        }
      }
    };
    scan(distDir);
    if (offenders.length)
      throw new Error(`渲染侧库泄漏进主进程 bundle：\n  ${offenders.join("\n  ")}`);
  },
});

export default defineConfig(({ mode, command }) => {
  const rendererOnly = mode === "whiteboard-benchmark";
  const perfBuild = command === "build" && !rendererOnly ? createPerfBuild(__dirname) : undefined;
  const perfDefine = { __TAU_PERF_BUILD_ID__: JSON.stringify(perfBuild?.id ?? "development") };
  const desktopRuntime = rendererOnly ? () => false as const : electron;
  if (!rendererOnly) rmSync("dist-electron", { recursive: true, force: true });

  return {
    define: perfDefine,
    base: rendererOnly ? "./" : undefined,
    resolve: {
      dedupe: [
        "react",
        "react-dom",
        "slate",
        "slate-react",
        "react-dnd",
        "react-dnd-html5-backend",
        "dnd-core",
      ],
      alias: {
        "@": path.resolve(__dirname, "src"),
        "@quick-card": path.resolve(__dirname, "quick-card"),
        "@editor": path.resolve(__dirname, "src/components/Editor"),
        "@tau/editor-collab": path.resolve(__dirname, "../../packages/editor-collab"),
        "@tau/db-schema": path.resolve(__dirname, "../../packages/db-schema"),
        "@tau/rpc": path.resolve(__dirname, "../../packages/rpc"),
        "@tau/platform": path.resolve(__dirname, "../../packages/platform"),
        "@tau/shared": path.resolve(__dirname, "../../packages/shared"),
        "@tau/share-cloudflare/contracts": path.resolve(
          __dirname,
          "../share-cloudflare/contracts/index.ts"
        ),
      },
    },
    plugins: [
      embedpdfDedupePlugin("renderer"),
      queryDatabaseWorkerPlugin(build),
      ...(perfBuild ? [perfSymbolsPlugin(perfBuild, "renderer")] : []),
      {
        name: "tau-theme-bootstrap",
        transformIndexHtml: () => [
          { tag: "script", children: createThemeBootstrapScript(), injectTo: "head-prepend" },
        ],
      },
      react(),
      tailwindcss(),
      desktopRuntime({
        main: {
          entry: {
            index: "src-electron/main/index.ts",
            // 发布站点生成跑在 worker_threads 里（modules/publish-generator-client）
            "publish-generator-worker": "src-electron/main/workers/publish-generator.worker.ts",
            "whiteboard-compact-worker": "src-electron/main/workers/whiteboard-compact.worker.ts",
            "whiteboard-append-worker": "src-electron/main/workers/whiteboard-append.worker.ts",
            // 知识地图离线计算（向量近邻 + 主题划分 + 布局）跑在 worker_threads 里（modules/knowledge-map-builder）
            "knowledge-map-worker": "src-electron/main/workers/knowledge-map.worker.ts",
            "topic-insights-candidate-worker":
              "src-electron/main/workers/topic-insights-candidate.worker.ts",
            "pi-conversation-turn-worker":
              "src-electron/main/workers/pi-conversation-turn.worker.ts",
            "local-inference-worker": "src-electron/main/workers/local-inference.worker.ts",
            "perf-cpu-worker": "src-electron/main/workers/perf-cpu.worker.ts",
            "content-import-worker": "src-electron/main/workers/content-import.worker.ts",
            "plugin-backend-worker": "src-electron/main/workers/plugin-backend.worker.ts",
            // PDF 文本与目录抽取跑在 worker_threads 里，复用渲染端产出的单份 WASM
            "pdf-extract-worker": "src-electron/main/workers/pdf-extract.worker.ts",
            "ebook-parse-worker": "src-electron/main/workers/ebook-parse.worker.ts",
          },
          onstart(args) {
            if (process.env.VSCODE_DEBUG) {
              console.log(/* For `.vscode/.debug.script.mjs` */ "[startup] Electron App");
            } else {
              args.startup();
            }
          },
          vite: {
            define: perfDefine,
            plugins: [embedpdfDedupePlugin("main")],
            resolve: {
              // 主进程共用桌面入口的 pi-ai，避免不同 peer 实例重复进入同一 bundle。
              dedupe: ["@earendil-works/pi-ai"],
              alias: {
                "@": path.resolve(__dirname, "src"),
                "@tau/contracts": path.resolve(__dirname, "../../packages/contracts"),
                "@tau/rpc": path.resolve(__dirname, "../../packages/rpc"),
                "@tau/shared": path.resolve(__dirname, "../../packages/shared"),
                "@tau/db-schema": path.resolve(__dirname, "../../packages/db-schema"),
                "@tau/share-cloudflare/contracts": path.resolve(
                  __dirname,
                  "../share-cloudflare/contracts/index.ts"
                ),
              },
            },
            build: {
              sourcemap: perfBuild ? "hidden" : false,
              minify: true,
              outDir: "dist-electron/main",
              rolldownOptions: {
                // 跨入口常量内联会丢失 Pi 工具共享符号；保留模块绑定。
                optimization: { inlineConst: false },
                external: [
                  ...runtimeDependencyExternals,
                  // Exclude large renderer-only packages to prevent memory overflow
                  ...mainRendererExternals,
                ],
                // @tau/ui 桶 re-export 的动画组件会在解析期触碰 framer-motion 的
                // "use client" 指令（产物经 tree-shaking 已不含渲染库），静音解析期
                // 告警；真正的泄漏由 rendererLibGuard 在产物级把关
                checks: { moduleLevelDirective: false },
                plugins: [
                  agentRuntimeWorkerPlugin(build, __dirname, {
                    define: perfDefine,
                    sourcemap: perfBuild ? "hidden" : false,
                  }),
                  ...(perfBuild ? [perfSymbolsPlugin(perfBuild, "main")] : []),
                  rendererLibGuard("dist-electron/main"),
                  {
                    name: "copy-tailwind-runtime-worker",
                    closeBundle() {
                      fs.ensureDirSync("dist-electron/main/workers");
                      fs.copySync(
                        "src-electron/main/workers/tailwind-runtime-worker.js",
                        "dist-electron/main/workers/tailwind-runtime-worker.js"
                      );
                    },
                  },
                  // ffmpeg 改为运行时按需下载，不再随应用打包
                ],
              },
            },
          },
        },
        preload: {
          input: "src-electron/preload/index.ts",
          vite: {
            define: perfDefine,
            plugins: [embedpdfDedupePlugin("main")],
            resolve: {
              alias: {
                "@": path.resolve(__dirname, "src"),
                "@tau/db-schema": path.resolve(__dirname, "../../packages/db-schema"),
              },
            },
            build: {
              sourcemap: perfBuild ? "hidden" : false,
              minify: true,
              outDir: "dist-electron/preload",
              rolldownOptions: {
                external: runtimeDependencyExternals,
                plugins: [
                  ...(perfBuild ? [perfSymbolsPlugin(perfBuild, "preload")] : []),
                  rendererLibGuard("dist-electron/preload"),
                ],
              },
            },
          },
        },
      }),
    ],
    clearScreen: false,
    server: {
      port: 6174,
      strictPort: true,
      watch: {
        followSymlinks: false,
        ignored: ["**/blog/**"],
      },
    },
    envPrefix: ["VITE_"],
    // 预构建从下方 HTML 入口扫描，避免把引用主进程的测试当作浏览器入口。
    optimizeDeps: {
      exclude: ["blog"],
    },
    build: {
      outDir: rendererOnly ? "output/whiteboard-acceptance/renderer" : "dist",
      minify: "oxc" as const,
      sourcemap: perfBuild ? "hidden" : false,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 2000,
      rolldownOptions: {
        // framer-motion（motion/react 的实际实现）为兼容 RSC 在每个模块顶部带
        // "use client"，纯客户端 Electron 环境无语义，逐模块告警纯属噪音
        checks: { moduleLevelDirective: false },
        input: {
          index: path.resolve(__dirname, "index.html"),
          auxiliary: path.resolve(__dirname, "auxiliary.html"),
          "pomodoro-audio": path.resolve(__dirname, "pomodoro-audio.html"),
          "content-runtime": path.resolve(__dirname, "content-runtime.html"),
          "plugin-window": path.resolve(__dirname, "plugin-window.html"),
        },
        output: {
          // 保留跨分包的模块初始化顺序，避免并行加载时提前访问常量或基类。
          strictExecutionOrder: true,
          // 固定唯一压缩 WASM 载荷的文件名，供主进程 PDF 索引 worker 直接复用，避免双份打包。
          chunkFileNames: chunkInfo =>
            chunkInfo.name === "embedpdf-wasm-inline"
              ? "assets/embedpdf-wasm-inline.js"
              : "assets/[name]-[hash].js",
          codeSplitting: {
            groups: [
              {
                name: "embedpdf-wasm-inline",
                test: /[/\\]wasm-inline\.js$/,
                priority: 60,
              },
              { name: "react", test: /[/\\]node_modules[/\\]react[/\\]/, priority: 50 },
              { name: "react-dom", test: /[/\\]node_modules[/\\]react-dom[/\\]/, priority: 40 },
              {
                name: "react-router-dom",
                test: /[/\\]node_modules[/\\]react-router-dom[/\\]/,
                priority: 30,
              },
              {
                name: "mermaid",
                test: /[/\\]node_modules[/\\]mermaid[/\\]/,
                priority: 20,
                // 日期和工具函数也被窗口使用，独立分包才能让图表引擎留到真正渲染时加载。
                includeDependenciesRecursively: false,
              },
              { name: "katex", test: /[/\\]node_modules[/\\]katex[/\\]/, priority: 10 },
            ],
          },
        },
      },
      target: "esnext",
    },
  };
});
