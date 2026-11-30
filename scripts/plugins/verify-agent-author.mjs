import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const suppliedProject = process.argv.find(arg => arg.startsWith("--built-project="))?.slice(16);
const temporary = suppliedProject
  ? undefined
  : await mkdtemp(path.join(tmpdir(), "tau-agent-author-"));
const author = suppliedProject
  ? path.resolve(suppliedProject)
  : path.join(temporary, "干净作者 project");
const runId = randomUUID();
const output = path.join(root, "output/agent-extension-author", runId);
const sdk = path.resolve(
  process.argv.find(arg => arg.startsWith("--sdk="))?.slice(6) ??
    path.join(root, "output/agent-extension-sdk")
);
await mkdir(output, { recursive: true });
const report = {
  runId,
  startedAt: new Date().toISOString(),
  status: "running",
  sourceAliases: false,
  published: false,
};
async function run(command, args, cwd) {
  await new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    const child = spawn(command, args, { cwd, env, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("exit", code =>
      code === 0 ? resolve() : reject(new Error(`Author command exited ${code}`))
    );
  });
}
async function pnpmEntry() {
  if (process.env.npm_execpath) return process.env.npm_execpath;
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(directory, "node_modules/pnpm/bin/pnpm.cjs");
    try {
      await access(candidate);
      return candidate;
    } catch {
      // PATH entries may not contain pnpm.
    }
    if (process.platform !== "win32") {
      try {
        return await realpath(path.join(directory, "pnpm"));
      } catch {
        // Continue with the next PATH entry.
      }
    }
  }
  throw new Error("Cannot locate the installed pnpm Node entry");
}
try {
  let manifest;
  const resource = JSON.stringify({ answer: 42 }) + "\n";
  const pnpm = suppliedProject ? undefined : await pnpmEntry();
  if (!suppliedProject) {
    await cp(path.join(root, "plugins/tau-plugin-template"), author, {
      recursive: true,
      filter: source => !["node_modules", "dist", "output", ".git"].includes(path.basename(source)),
    });
    await rm(path.join(author, "pnpm-lock.yaml"));
    const pkg = JSON.parse(await readFile(path.join(author, "package.json"), "utf8"));
    for (const name of ["plugins", "ui"]) {
      const { version } = JSON.parse(
        await readFile(path.join(root, `packages/${name}/package.json`), "utf8")
      );
      pkg.dependencies[`@tau/${name}`] =
        `file:${sdk.replaceAll("\\", "/")}/xiongtao.xt-tau-${name}-${version}.tgz`;
    }
    pkg.devDependencies["@types/node"] = "20.2.1";
    await writeFile(path.join(author, "package.json"), JSON.stringify(pkg, null, 2));
    manifest = {
      id: "example.author-agent",
      name: "Agent author verification",
      version: "1.0.0",
      description: "Loads a packaged runtime and its original resource.",
      targets: { desktop: { minAppVersion: "0.68.1" } },
      agent: {
        apiVersion: 1,
        runtime: "node",
        modules: ["agent/runtime.mjs"],
        engines: { pi: "1.5.2" },
        assets: ["agent/插件 依赖/answer.json"],
      },
    };
    await writeFile(path.join(author, "manifest.json"), JSON.stringify(manifest, null, 2));
    await mkdir(path.join(author, "src/agent"), { recursive: true });
    await cp(
      path.join(root, "scripts/plugins/fixtures/agent-runtime/index.tsx"),
      path.join(author, "src/index.tsx")
    );
    await cp(
      path.join(root, "scripts/plugins/fixtures/agent-runtime/runtime.ts"),
      path.join(author, "src/agent/runtime.ts")
    );
    await mkdir(path.join(author, "agent/插件 依赖"), { recursive: true });
    await writeFile(path.join(author, "agent/插件 依赖/answer.json"), resource);
    await writeFile(
      path.join(author, "README.md"),
      "# Agent author verification\n\nLoads a Node runtime and a packaged JSON resource.\n"
    );
    await run(
      process.execPath,
      [
        pnpm,
        "install",
        "--ignore-scripts",
        "--package-import-method=copy",
        "--virtual-store-dir=../store",
        "--config.virtual-store-dir-max-length=30",
      ],
      author
    );
  } else manifest = JSON.parse(await readFile(path.join(author, "manifest.json"), "utf8"));
  const installed = await realpath(path.join(author, "node_modules/@tau/plugins"));
  assert(
    installed.startsWith((await realpath(path.dirname(author))) + path.sep),
    "Author SDK must be installed independently"
  );
  const contract = JSON.parse(await readFile(path.join(installed, "package.json"), "utf8"));
  for (const entry of ["./agent", "./agent-services", "./agent-protocol"])
    assert(
      contract.exports[entry]?.types && contract.exports[entry]?.default,
      `Missing author export: ${entry}`
    );
  assert(
    !Object.values(contract.dependencies).some(value => String(value).startsWith("workspace:"))
  );
  if (!suppliedProject) await run(process.execPath, [pnpm, "build"], author);
  const pointer = JSON.parse(
    await readFile(path.join(author, "dist", `tau-build-${manifest.id}.json`), "utf8")
  );
  const builtRoot = path.join(author, "dist", pointer.directory);
  const built = JSON.parse(await readFile(path.join(builtRoot, "manifest.json"), "utf8"));
  assert.equal(built.profile, "agent-v1");
  assert.deepEqual(built.agent, manifest.agent);
  for (const [file, digest] of Object.entries(built.integrity))
    assert.equal(
      createHash("sha256")
        .update(await readFile(path.join(builtRoot, file)))
        .digest("hex"),
      digest
    );
  assert.equal(await readFile(path.join(builtRoot, manifest.agent.assets[0]), "utf8"), resource);
  const zip = path.join(output, `${manifest.id}-${manifest.version}.zip`);
  await cp(path.join(author, "dist", path.basename(zip)), zip);
  Object.assign(report, {
    status: "passed",
    artifact: zip,
    independentInstall: true,
    typecheck: suppliedProject ? "not-run" : true,
    zipBuild: suppliedProject ? "existing-output-verified" : true,
    shortenedVirtualStore: !installed.startsWith(author + path.sep),
    integrityVerified: true,
  });
} catch (error) {
  Object.assign(report, {
    status: "failed",
    authorProject: author,
    error: error instanceof Error ? error.stack : String(error),
  });
  process.exitCode = 1;
} finally {
  const safeCleanup =
    !temporary || path.dirname(path.resolve(temporary)) === path.resolve(tmpdir());
  if (!safeCleanup) {
    report.status = "failed";
    report.error = "Author cleanup escaped temporary directory";
    process.exitCode = 1;
  }
  if (safeCleanup && temporary && report.status === "passed")
    await rm(temporary, { recursive: true, force: true });
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await writeFile(
    path.join(root, "output/agent-extension-author/latest.json"),
    JSON.stringify(report, null, 2) + "\n"
  );
  console.log(JSON.stringify(report, null, 2));
}
