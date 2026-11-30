import { isBuiltin } from "node:module";
import { join } from "node:path";

export async function buildAgentRuntimeVerification(desktop) {
  const { build } = await import("vite");
  return build({
    configFile: false,
    root: desktop,
    logLevel: "error",
    resolve: { alias: { "@": join(desktop, "src") } },
    build: {
      emptyOutDir: false,
      outDir: join(desktop, "output/agent-runtime-process"),
      lib: {
        entry: {
          node: join(desktop, "src-electron/main/modules/agent-runtime/node.ts"),
          electron: join(desktop, "src-electron/main/modules/agent-runtime/electron.ts"),
          worker: join(desktop, "src-electron/main/workers/agent-runtime.worker.ts"),
          interactions: join(desktop, "src-electron/main/modules/pi-session-interactions.ts"),
          session: join(desktop, "src-electron/main/modules/agent-runtime/session.ts"),
          bridge: join(desktop, "src-electron/main/modules/pi-session-bridge.ts"),
          access: join(desktop, "src-electron/main/modules/pi-session-access.ts"),
          execution: join(desktop, "src-electron/main/modules/pi-host-tool.ts"),
          artifacts: join(desktop, "src-electron/main/modules/agent-runtime/artifacts.ts"),
          catalog: join(desktop, "src-electron/main/modules/agent-runtime/module-catalog.ts"),
          plugins: join(desktop, "scripts/agent-runtime-verification-plugins.mjs"),
          backend: join(desktop, "scripts/agent-runtime-verification-backend.mjs"),
          "backend-worker": join(desktop, "src-electron/main/workers/plugin-backend.worker.ts"),
        },
        formats: ["es"],
        fileName: (_format, name) => name + ".mjs",
      },
      rolldownOptions: {
        external: id =>
          isBuiltin(id) ||
          id === "electron" ||
          id === "adm-zip" ||
          id.startsWith("@earendil-works/"),
        output: { chunkFileNames: "chunks/[name]-[hash].mjs" },
      },
    },
  });
}
