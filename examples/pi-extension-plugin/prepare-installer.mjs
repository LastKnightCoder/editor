import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const project = dirname(fileURLToPath(import.meta.url));
let root = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
let metadata;
while (true) {
  try {
    const candidate = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    if (candidate.name === "@earendil-works/pi-coding-agent") {
      metadata = candidate;
      break;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const parent = dirname(root);
  if (parent === root) throw new Error("Pi package metadata is unavailable");
  root = parent;
}
const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  write: false,
  treeShaking: true,
  logLevel: "error",
};
const installer = await build({
  ...shared,
  stdin: {
    contents:
      'export { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";',
    resolveDir: project,
    sourcefile: "pi-public-installer.ts",
    loader: "ts",
  },
  banner: {
    js: 'import { createRequire as __tauCreateRequire } from "node:module"; const require = __tauCreateRequire(import.meta.url);',
  },
});
const worker = await build({ ...shared, entryPoints: [join(project, "src/install-worker.ts")] });
const generated = join(project, "generated");
await mkdir(generated, { recursive: true });
await writeFile(
  join(generated, "pi-installer.ts"),
  [
    `export const installerCode = ${JSON.stringify(installer.outputFiles[0].text)};`,
    `export const installerMetadata = ${JSON.stringify(metadata)};`,
    `export const installerWorkerCode = ${JSON.stringify(worker.outputFiles[0].text)};`,
  ].join("\n") + "\n"
);
