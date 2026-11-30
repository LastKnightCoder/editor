import { isBuiltin } from "node:module";
import { dirname, join, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "vite";
import {
  runtimeDependencyExternals,
  mainRendererExternals,
} from "./runtime-dependency-externals.mjs";
import { buildAgentRuntimeWorker } from "./build-agent-runtime-worker.mjs";

export async function buildAgentRuntimeApplication({ version } = {}) {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const packagePath = join(desktop, "package.json");
  const metadata = JSON.parse(readFileSync(packagePath, "utf8"));
  const versionPlugins = version
    ? [
        {
          name: "verification-host-version",
          enforce: "pre",
          resolveId(source, importer) {
            const candidate = isAbsolute(source)
              ? resolve(source)
              : importer && source.startsWith(".")
                ? resolve(dirname(importer.split("?")[0]), source)
                : undefined;
            if (candidate === packagePath) return "\0verification-host-metadata";
          },
          load(id) {
            if (id === "\0verification-host-metadata")
              return `export const version = ${JSON.stringify(version)}; export const dependencies = ${JSON.stringify(metadata.dependencies)}; export default ${JSON.stringify({ ...metadata, version })};`;
          },
        },
      ]
    : [];
  const entry = join(desktop, "scripts/agent-runtime-application-entry.mjs");
  const isolatedPaths = "\0agent-application-paths";
  const originalPaths = join(desktop, "src-electron/main/utils/PathUtil.ts").replaceAll("\\", "/");
  const externals = [...runtimeDependencyExternals, ...mainRendererExternals];
  const result = await build({
    configFile: false,
    root: desktop,
    logLevel: "error",
    resolve: {
      alias: { "@": join(desktop, "src") },
      dedupe: [
        "@earendil-works/pi-ai",
        "@earendil-works/pi-agent-core",
        "@earendil-works/pi-coding-agent",
        "@earendil-works/pi-tui",
      ],
    },
    define: { __dirname: JSON.stringify(join(desktop, "dist-electron/main")) },
    plugins: [
      ...versionPlugins,
      {
        name: "isolated-application-profile",
        enforce: "pre",
        resolveId(source, importer) {
          if (source === entry) return entry;
          if (source.includes("?agent-original-path")) return source;
          const candidate = isAbsolute(source)
            ? resolve(source)
            : importer && source.startsWith(".")
              ? resolve(dirname(importer), source)
              : undefined;
          if (
            candidate?.replaceAll("\\", "/").replace(/\.ts$/, "") ===
            originalPaths.replace(/\.ts$/, "")
          )
            return isolatedPaths;
        },
        load(id) {
          if (id === isolatedPaths)
            return `import Original from ${JSON.stringify(originalPaths + "?agent-original-path")}; export default class extends Original { static getHomeDir() { const root = process.env.TAU_AGENT_TEST_PROFILE; if (!root) throw new Error('Isolated profile is missing'); return root; } }`;
          if (id === entry)
            return [
              `export {default as host} from ${JSON.stringify(join(desktop, "src-electron/main/modules/pi-session-host.ts"))};`,
              `export {default as settings} from ${JSON.stringify(join(desktop, "src-electron/main/modules/user-setting.ts"))};`,
              `export {default as database} from ${JSON.stringify(join(desktop, "src-electron/main/modules/database.ts"))};`,
              `export {default as usage} from ${JSON.stringify(join(desktop, "src-electron/main/modules/model-usage/index.ts"))};`,
              `export {installAgentRuntimePackageIpc} from ${JSON.stringify(join(desktop, "src-electron/main/modules/agent-runtime/package-ipc.ts"))};`,
              `export {PluginUpdates} from ${JSON.stringify(join(desktop, "src-electron/main/services/plugin-updates.ts"))};`,
              `export {readPluginPackage} from ${JSON.stringify(join(desktop, "src-electron/main/services/plugin-package.ts"))};`,
              `export {getAgentRuntimeModules} from ${JSON.stringify(join(desktop, "src-electron/main/services/agent-runtime-modules.ts"))};`,
              `export {publicationGitService} from ${JSON.stringify(join(desktop, "src-electron/main/services/publication-git-service.ts"))};`,
              `export {default as resource} from ${JSON.stringify(join(desktop, "src-electron/main/modules/resource.ts"))};`,
              `export {agentRendererServices} from ${JSON.stringify(join(desktop, "src-electron/main/services/agent-renderer-services.ts"))};`,
              `export {createApplicationAgentServices} from ${JSON.stringify(join(desktop, "src-electron/main/services/agent-host-services.ts"))};`,
              `export {default as ChatSessionTable} from ${JSON.stringify(join(desktop, "src-electron/main/modules/tables/chat-session.ts"))};`,
              `export {chatSessionDirOf} from ${JSON.stringify(join(desktop, "src-electron/main/modules/pi-session-paths.ts"))};`,
            ].join("\n");
        },
      },
    ],
    ssr: { noExternal: true },
    build: {
      ssr: true,
      minify: true,
      emptyOutDir: false,
      outDir: join(desktop, "output/agent-runtime-application"),
      lib: { entry, formats: ["cjs"], fileName: () => "application.cjs" },
      rolldownOptions: {
        optimization: { inlineConst: false },
        external: id =>
          isBuiltin(id) ||
          id === "electron" ||
          externals.some(name => id === name || id.startsWith(name + "/")),
        output: {
          entryFileNames: "application.cjs",
          chunkFileNames: "chunks/[name]-[hash].cjs",
        },
        checks: { moduleLevelDirective: false },
      },
    },
  });
  const bundles = Array.isArray(result) ? result : [result];
  if (
    !bundles.some(bundle =>
      bundle.output?.some(
        item => item.type === "chunk" && item.code.includes("TAU_AGENT_TEST_PROFILE")
      )
    )
  )
    throw new Error("Application profile isolation was not included in the build");
  await buildAgentRuntimeWorker(build, desktop, { logLevel: "error" });
  await build({
    configFile: false,
    root: desktop,
    logLevel: "error",
    resolve: { alias: { "@": join(desktop, "src") } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: versionPlugins,
    build: {
      emptyOutDir: false,
      outDir: join(desktop, "output/agent-runtime-application"),
      lib: {
        entry: join(desktop, "scripts/agent-runtime-application-renderer.mjs"),
        name: "TauAgentVerification",
        formats: ["iife"],
        fileName: () => "renderer.js",
      },
      rolldownOptions: { checks: { moduleLevelDirective: false } },
    },
  });
  writeFileSync(
    join(desktop, "output/agent-runtime-application/host-version.json"),
    JSON.stringify({ version: version ?? metadata.version, fixture: true })
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildAgentRuntimeApplication();
  console.log("Application session verification bundle built.");
}
