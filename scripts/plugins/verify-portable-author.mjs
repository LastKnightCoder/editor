import { cp, mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCommand } from "./spawn-command.mjs";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const directory = await mkdtemp(path.join(tmpdir(), "tau-portable-author-"));
const author = path.join(directory, "独立作者 project");
const output = path.resolve(
  process.argv[2] ?? path.join(root, "output/plugin-phase-a/author-report.json")
);
const report = {
  status: "running",
  directory,
  author,
  checks: [],
  startedAt: new Date().toISOString(),
};
const frozenTemplate = process.argv.includes("--frozen-template");
const published = process.argv.includes("--published");
const sdkDirectory = process.argv.find(value => value.startsWith("--sdk-directory="))?.slice(16);
if (published && sdkDirectory) throw new Error("npm 验证不能同时指定本地 SDK 目录");

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, TAU_AUTHOR_SANDBOX_ROOT: directory };
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    const [executable, executableArgs] = resolveCommand(command, args);
    const child = spawn(executable, executableArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let result = "";
    child.stdout.on("data", chunk => {
      result += chunk;
    });
    child.stderr.on("data", chunk => {
      result += chunk;
    });
    child.once("error", reject);
    child.once("exit", code =>
      code === 0
        ? resolve(result)
        : reject(new Error(`${command} ${args.join(" ")} 退出 ${code}\n${result.slice(-6000)}`))
    );
  });
}
try {
  const sdk = sdkDirectory ? path.resolve(sdkDirectory) : path.join(directory, "sdk");
  if (!published && !sdkDirectory) {
    console.log("生成本地 SDK/UI tarball");
    await run(process.execPath, ["scripts/plugins/package-sdk.mjs", sdk], root);
  }
  await cp(path.join(root, "plugins/tau-plugin-template"), author, {
    recursive: true,
    filter: source => !["node_modules", "dist", ".git", ".sdk"].includes(path.basename(source)),
  });
  if (!frozenTemplate) await rm(path.join(author, "pnpm-lock.yaml"), { force: true });
  const pluginVersion = JSON.parse(
    await readFile(path.join(root, "packages/plugins/package.json"), "utf8")
  ).version;
  const uiVersion = JSON.parse(
    await readFile(path.join(root, "packages/ui/package.json"), "utf8")
  ).version;
  if (!published)
    await run(
      process.execPath,
      [
        "use-local-sdk.mjs",
        path.join(sdk, `xiongtao.xt-tau-plugins-${pluginVersion}.tgz`),
        path.join(sdk, `xiongtao.xt-tau-ui-${uiVersion}.tgz`),
      ],
      author
    );
  report.sdkSource = published ? "npm" : "local-tarball";
  if (!published) report.sdkDirectory = sdk;
  await cp(
    path.join(root, "scripts/plugins/fixtures/portable-contract-check.tsx"),
    path.join(author, "src/contract-check.tsx")
  );
  await cp(
    path.join(root, "scripts/plugins/fixtures/inspect-portable-build.mjs"),
    path.join(author, "inspect-build.mjs")
  );
  console.log("仓库外安装独立依赖并构建同一模板");
  await run(
    "pnpm",
    [
      "install",
      "--ignore-scripts",
      "--prefer-offline",
      "--package-import-method=copy",
      "--virtual-store-dir=../virtual-store",
      "--config.virtual-store-dir-max-length=30",
      ...(frozenTemplate ? ["--frozen-lockfile"] : []),
      "--store-dir",
      path.join(directory, "store"),
    ],
    author
  );
  await run(
    "pnpm",
    [
      "install",
      "--ignore-scripts",
      "--frozen-lockfile",
      "--package-import-method=copy",
      "--virtual-store-dir=../virtual-store",
      "--config.virtual-store-dir-max-length=30",
      "--store-dir",
      path.join(directory, "store"),
    ],
    author
  );
  await run("pnpm", ["build"], author);
  const inspection = await run(process.execPath, ["inspect-build.mjs"], author);
  report.artifact = JSON.parse(inspection.trim().split("\n").at(-1));
  report.typecheck = { strict: true, skipLibCheck: true };
  report.templateLockfileReused = frozenTemplate;
  report.checks.push(
    "仓库外类型检查与构建",
    "无 workspace 链接与宿主私有入口",
    "三端兼容矩阵与包完整性",
    "旧格式校验拒绝跨端开发包",
    "冻结锁文件安装"
  );
  const manifestPath = path.join(author, "manifest.json");
  const manifestText = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  const pointer = path.join(author, "dist", `tau-build-${manifest.id}.json`);
  const originalPointer = await readFile(pointer, "utf8");
  const sourcePath = path.join(author, "src/index.tsx");
  const source = await readFile(sourcePath, "utf8");
  for (const invalidImport of [
    "import { readFileSync } from 'node:fs'; console.log(readFileSync('unused'));",
    "import { createPluginEnvironmentStore } from '@tau/plugins/environment-host'; console.log(createPluginEnvironmentStore);",
  ]) {
    await writeFile(sourcePath, source + "\n" + invalidImport);
    await assert.rejects(run(process.execPath, ["build.mjs"], author));
    assert.equal(await readFile(pointer, "utf8"), originalPointer);
  }
  await writeFile(sourcePath, source);
  for (const patch of [{ permissions: ["whiteboards:read"] }, { version: "invalid-version" }]) {
    await writeFile(manifestPath, JSON.stringify({ ...JSON.parse(manifestText), ...patch }));
    await assert.rejects(run(process.execPath, ["build.mjs"], author));
    assert.equal(await readFile(pointer, "utf8"), originalPointer);
  }
  await writeFile(manifestPath, manifestText);
  report.checks.push("未开放的移动权限和无效版本在构建时拒绝");
  await assert.rejects(run(process.execPath, ["install-local.mjs"], author), /不能写入正式客户端/);
  report.checks.push("Node 与宿主入口依赖被拒绝", "构建失败保留上一产物", "正式目录安装被阻止");
  const archive = path.join(
    author,
    "dist",
    `${JSON.parse(manifestText).id}-${JSON.parse(manifestText).version}.zip`
  );
  const editorManifest = JSON.parse(manifestText);
  for (const platform of ["desktop", "android", "ios"])
    editorManifest.targets[platform] = {
      minAppVersion: editorManifest.targets[platform].minAppVersion,
    };
  await writeFile(manifestPath, JSON.stringify(editorManifest, null, 2));
  await writeFile(sourcePath, "export { default } from '../examples/editor';\n");
  await run("pnpm", ["build"], author);
  const editorInspection = await run(
    process.execPath,
    ["inspect-build.mjs", "example.note"],
    author
  );
  report.editorArtifact = JSON.parse(editorInspection.trim().split("\n").at(-1));
  await cp(archive, path.join(author, "dist/editor-example.zip"));
  report.editorArtifact.archive = path.join(author, "dist/editor-example.zip");
  report.checks.push("同一模板的编辑器入口直接注册贡献");
  {
    const desktopVersion = JSON.parse(
      await readFile(path.join(root, "apps/desktop/package.json"), "utf8")
    ).version;
    const minimumDesktopVersion = "0.70.0";
    await writeFile(
      manifestPath,
      JSON.stringify(
        { ...manifest, targets: { desktop: { minAppVersion: minimumDesktopVersion } } },
        null,
        2
      )
    );
    await writeFile(sourcePath, "export { default } from '../examples/importer';\n");
    await run("pnpm", ["build"], author);
    const importerInspection = await run(process.execPath, ["inspect-build.mjs"], author);
    report.importerArtifact = JSON.parse(importerInspection.trim().split("\n").at(-1));
    report.importerArtifact.desktopSourceVersion = desktopVersion;
    report.importerArtifact.minimumDesktopVersion = minimumDesktopVersion;
    await cp(archive, path.join(author, "dist/importer-example.zip"));
    report.importerArtifact.archive = path.join(author, "dist/importer-example.zip");
    report.checks.push("流式 JSONL 导入示例在仓库外完成类型检查与打包");
  }
  await writeFile(manifestPath, manifestText);
  await writeFile(sourcePath, source);
  await run("pnpm", ["build"], author);
  const finalInspection = await run(process.execPath, ["inspect-build.mjs"], author);
  const finalArtifact = JSON.parse(finalInspection.trim().split("\n").at(-1));
  assert.deepEqual(finalArtifact.packageIntegrity, report.artifact.packageIntegrity);
  report.artifact = { ...finalArtifact, archive };
  report.status = "passed";
  report.runtimeActivation = "未执行；阶段 A 验证作者构建与兼容契约，正式宿主接线属于后续阶段";
  console.log(`仓库外验证通过：${author}`);
} catch (error) {
  report.status = "failed";
  report.error = String(error);
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
}
