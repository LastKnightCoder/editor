import { isBuiltin } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeDependencyExternals } from "./runtime-dependency-externals.mjs";

export async function buildAgentRuntimeWorker(build, desktop, options = {}) {
  return build({
    configFile: false,
    root: desktop,
    logLevel: options.logLevel ?? "warn",
    define: options.define,
    resolve: { alias: { "@": resolve(desktop, "src") } },
    build: {
      outDir: resolve(desktop, "dist-electron/main"),
      emptyOutDir: false,
      sourcemap: options.sourcemap ?? false,
      target: "node22",
      minify: true,
      lib: {
        entry: resolve(desktop, "src-electron/main/workers/agent-runtime.worker.ts"),
        formats: ["es"],
        fileName: () => "agent-runtime-worker.mjs",
      },
      rolldownOptions: {
        external: (id, importer) => {
          if (id === "electron" || id.startsWith("electron/"))
            throw new Error(`Agent 容器不能依赖 Electron 主进程模块：${importer} → ${id}`);
          return (
            isBuiltin(id) ||
            id.startsWith("@earendil-works/") ||
            runtimeDependencyExternals.some(
              dependency => id === dependency || id.startsWith(`${dependency}/`)
            )
          );
        },
        output: { chunkFileNames: "agent-runtime/[name]-[hash].mjs" },
      },
    },
  });
}

export function agentRuntimeWorkerPlugin(build, desktop, options = {}) {
  return {
    name: "tau-native-agent-runtime-worker",
    buildStart() {
      this.addWatchFile(resolve(desktop, "src-electron/main/workers/agent-runtime.worker.ts"));
    },
    async generateBundle() {
      // 必须在主构建 writeBundle 前落盘，复用它对嵌套产物的 sourcemap 归档。
      const result = await buildAgentRuntimeWorker(build, desktop, options);
      for (const output of Array.isArray(result) ? result : [result]) {
        for (const chunk of output.output ?? []) {
          if (chunk.type !== "chunk") continue;
          for (const id of Object.keys(chunk.modules)) if (existsSync(id)) this.addWatchFile(id);
        }
      }
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { build } = await import("vite");
  await buildAgentRuntimeWorker(build, fileURLToPath(new URL("..", import.meta.url)));
}
