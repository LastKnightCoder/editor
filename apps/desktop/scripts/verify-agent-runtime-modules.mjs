import assert from "node:assert/strict";
import { fork } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";
import { VERSION } from "@earendil-works/pi-coding-agent";

async function verify() {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const output = join(desktop, "output/agent-runtime-modules");
  const profile = mkdtempSync(join(tmpdir(), "tau-agent-modules-"));
  mkdirSync(output, { recursive: true });
  const runtimeLog = join(output, "runtime.log");
  writeFileSync(runtimeLog, "");
  const report = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    status: "running",
    profile,
    checks: {},
    errors: [],
    fullApplicationIntegration: false,
    rendererIntegration: false,
    runtimeLog,
  };
  const cleanup = [];
  try {
    await buildAgentRuntimeVerification(desktop);
    const bundles = join(desktop, "output/agent-runtime-process");
    const { RemotePiSession } = await import(pathToFileURL(join(bundles, "session.mjs")).href);
    const { nodeAgentProcess } = await import(pathToFileURL(join(bundles, "node.mjs")).href);
    const spawnElectron = process.versions.electron
      ? (await import(pathToFileURL(join(bundles, "electron.mjs")).href)).spawnElectronAgentRuntime
      : undefined;
    const { PiSessionAccess } = await import(pathToFileURL(join(bundles, "access.mjs")).href);
    const { AgentArtifactStore } = await import(pathToFileURL(join(bundles, "artifacts.mjs")).href);
    const artifacts = new AgentArtifactStore(join(profile, "artifacts"));
    cleanup.push(() => artifacts.dispose());
    const { AgentRuntimeModuleCatalog } = await import(
      pathToFileURL(join(bundles, "catalog.mjs")).href
    );
    const moduleCatalog = new AgentRuntimeModuleCatalog(artifacts);
    cleanup.push(() => moduleCatalog.dispose());
    const access = new PiSessionAccess();
    const lifecycle = join(profile, "lifecycle.jsonl");
    const entry = join(profile, "module.mjs");
    writeFileSync(
      entry,
      `import { appendFileSync } from 'node:fs'; export default { apiVersion: 1, configure(ctx) {
    ctx.register({ dispose() { appendFileSync(ctx.bundle.source.log, JSON.stringify({ revision: ctx.bundle.revision, pid: process.pid }) + '\\n'); if (ctx.bundle.source.hang) return new Promise(() => {}); } });
    if (ctx.bundle.source.fail) throw new Error('module activation failed');
  } };`
    );
    const start = async (label, source, contracts = [], prepared) => {
      const directory = join(profile, label);
      mkdirSync(directory, { recursive: true });
      const file = join(directory, "session.jsonl");
      let diagnostic = "";
      const child = spawnElectron
        ? undefined
        : fork(join(bundles, "worker.mjs"), [], {
            cwd: desktop,
            stdio: ["ignore", "pipe", "pipe", "ipc"],
            serialization: "advanced",
            windowsHide: true,
          });
      const transport = child
        ? nodeAgentProcess(child)
        : spawnElectron(join(bundles, "worker.mjs"), {
            cwd: desktop,
            name: "Tau module verification " + label,
            onOutput: (channel, data) => {
              appendFileSync(runtimeLog, data);
              if (channel === "stderr") diagnostic += data;
            },
          });
      cleanup.push(() => transport.terminate());
      child?.stderr.on("data", data => {
        appendFileSync(runtimeLog, data.toString());
        diagnostic += data.toString();
      });
      child?.stdout.on("data", data => appendFileSync(runtimeLog, data.toString()));
      const ended = new Promise(resolve => transport.onExit(resolve));
      const runtimeErrors = [];
      const pending = RemotePiSession.create({
        onError: error => runtimeErrors.push(error.message),
        id: randomUUID(),
        workspaceId: label,
        cwd: directory,
        agentDir: join(directory, "agent"),
        process: () => transport,
        access,
        tools: [],
        authorize: async () => undefined,
        systemPrompt: () => "Module lifecycle check",
        resolveWorkspace: (_target, previous) => previous,
        shutdownGraceMs: prepared ? 5000 : 100,
        initialization: {
          initialMessages: [],
          sessionFile: file,
          sessionDir: directory,
          piSessionId: randomUUID(),
          modules: [
            prepared ?? {
              entry,
              bundle: {
                providerId: "fixture",
                extensionId: label,
                revision: label,
                configurationRevision: "fixture",
                source: { log: lifecycle, ...source },
                runtimeModule: { pluginId: "fixture", entry: "module.mjs", revision: "fixture" },
                contracts,
                resources: [],
              },
            },
          ],
        },
      });
      return {
        pending,
        file,
        pid: () => transport.pid,
        ended,
        diagnostic: () => diagnostic,
        runtimeErrors,
      };
    };
    const failed = await start("failed-configuration", { fail: true });
    await assert.rejects(failed.pending, /module activation failed/);
    await failed.ended;
    access.acquire([failed.file])();
    report.checks.failedActivationReleasesItsProcessAndWriter = true;
    const records = () =>
      readFileSync(lifecycle, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line));
    assert.equal(records().filter(entry => entry.revision === "failed-configuration").length, 1);
    report.checks.failedActivationDisposesPartialResourcesExactlyOnce = true;
    const unknown = await start("missing-contract", {}, [
      { id: "absent.contract", major: 1, minMinor: 0 },
    ]);
    await assert.rejects(unknown.pending, error => error.code === "CONTRACT_UNAVAILABLE");
    await unknown.ended;
    access.acquire([unknown.file])();
    assert(!records().some(entry => entry.revision === "missing-contract"));
    report.checks.incompatibleContractRejectsBeforeModuleCode = true;
    const incompatibleEntry = join(profile, "incompatible-pi.mjs");
    writeFileSync(incompatibleEntry, "throw new Error('Incompatible Pi module was imported');");
    for (const [label, engines] of [
      ["wrong-pi-version", { pi: "999.0.0" }],
      ["undeclared-pi-version", undefined],
    ]) {
      const actor = await start(label, {}, [], {
        entry: incompatibleEntry,
        ...(engines ? { engines } : {}),
        bundle: {
          providerId: "fixture",
          extensionId: label,
          revision: label,
          configurationRevision: label,
          source: null,
          runtimeModule: { pluginId: "fixture", entry: "incompatible-pi.mjs", revision: label },
          contracts: [{ id: "tau.engine.pi", major: 1, minMinor: 0 }],
          resources: [],
        },
      });
      const current = await actor.pending;
      assert(actor.runtimeErrors.some(message => message.includes(label)));
      assert(!actor.runtimeErrors.some(message => message.includes("was imported")));
      assert(current.getActiveToolNames().includes("read"));
      await current.dispose();
      await actor.ended;
    }
    report.checks.piVersionMismatchAndMissingDeclarationSkipBeforeImportInRealProcess = true;
    const hung = await start("hanging-cleanup", { hang: true });
    const session = await hung.pending;
    await assert.rejects(
      session.dispose(),
      error => error.code === "SHUTDOWN_FORCED" && error.executionState === "unknown"
    );
    await hung.ended;
    access.acquire([hung.file])();
    assert.equal(records().filter(entry => entry.revision === "hanging-cleanup").length, 1);
    report.checks.unresponsiveDisposerTerminatesBeforeWriterHandoff = true;
    assert(
      [failed, unknown, hung].every(
        item => !/uncaughtException|unhandledRejection/.test(item.diagnostic())
      )
    );
    report.checks.noUnhandledRuntimeFailure = true;
    const commonJsEntry = join(profile, "commonjs-runtime.cjs");
    writeFileSync(
      commonJsEntry,
      "exports.default = { apiVersion: 1, configure(context) { const pi = context.native.use({ id: 'tau.engine.pi', major: 1, minMinor: 0, is: value => !!value.sdk }); context.register(pi.onSessionReady(({ session }) => session.sessionManager.appendCustomEntry('commonjs-runtime', { real: session instanceof pi.sdk.AgentSession }))); } };"
    );
    const commonJs = await start("commonjs-runtime", {}, [], {
      entry: commonJsEntry,
      engines: { pi: VERSION },
      bundle: {
        providerId: "fixture",
        extensionId: "commonjs",
        revision: "commonjs",
        configurationRevision: "commonjs",
        source: null,
        runtimeModule: { pluginId: "fixture", entry: "commonjs-runtime.cjs", revision: "commonjs" },
        contracts: [],
        resources: [],
      },
    });
    const commonJsSession = await commonJs.pending;
    assert(
      commonJsSession.sessionManager
        .getEntries()
        .some(
          entry =>
            entry.type === "custom" && entry.customType === "commonjs-runtime" && entry.data.real
        )
    );
    await commonJsSession.dispose();
    await commonJs.ended;
    report.checks.standardCommonJsDefaultUsesRealNativeBinding = true;
    const {
      PluginUpdates,
      readPluginPackage,
      evaluateDesktopPluginPackage,
      PluginHost,
      createMemoryStorage,
      definePlugin,
      AgentExtensionDirectory,
    } = await import(pathToFileURL(join(bundles, "plugins.mjs")).href);
    const pluginId = "fixture.agent-package";
    const pluginRoot = join(profile, "plugins");
    const installedRoot = join(pluginRoot, pluginId);
    const updates = new PluginUpdates(pluginRoot, "0.68.1");
    await updates.initialize();
    const directory = new AgentExtensionDirectory();
    cleanup.push(() => directory.dispose());
    const hash = code => createHash("sha256").update(code).digest("hex");
    const runtimeSource = `import { fixtureRevision } from './helper.mjs'; export default { apiVersion: 1, configure(context) {
    const pi = context.native.use({ id: 'tau.engine.pi', major: 1, minMinor: 0, is: value => !!value.sdk && typeof value.contributeResources === 'function' });
    context.register(pi.contributeResources({ extensionPaths: context.bundle.source.extensionPaths ?? [] }));
    context.register(pi.contributeResources({ extensionFactories: [{ name: 'artifact-late-check', factory(api) { api.registerCommand('artifact-late', { description: 'Read a retained relative dependency', handler: async phase => { const late = await import(new URL('./late.mjs?phase=' + encodeURIComponent(phase), import.meta.url).href); api.appendEntry('artifact-late', { revision: late.fixtureRevision, phase }); } }); } }] }));
    context.register(pi.onSessionReady(({ session }) => { session.sessionManager.appendCustomEntry('installed-plugin-runtime', { revision: context.bundle.revision, assetRevision: fixtureRevision, moduleReference: context.bundle.runtimeModule, realSession: session instanceof pi.sdk.AgentSession, pid: process.pid, tools: session.getAllTools().map(tool => tool.name) }); }));
  } };`;
    const install = async (version, pi = VERSION) => {
      const helperSource = "export const fixtureRevision = " + JSON.stringify(version) + ";";
      const code = `const { definePlugin } = require('@tau/plugins'); module.exports.default = definePlugin({ id: ${JSON.stringify(pluginId)}, name: 'Agent package verification', version: ${JSON.stringify(version)}, create() { return { activate(context) {
      const base = { providerId: 'pi', extensionId: 'example', revision: ${JSON.stringify(version)}, configurationRevision: ${JSON.stringify(version)}, source: {}, runtimeModule: { pluginId: context.pluginId, entry: 'runtime.mjs', revision: ${JSON.stringify(version)} }, contracts: [{ id: 'tau.engine.pi', major: 1, minMinor: 0 }], resources: [] };
      context.agentExtensions.register({ id: 'pi', async list() { return [base]; }, async prepare(request, call) { await call.report({ phase: 'prepared', revision: base.revision }); return { ...base, source: request.configuration }; } });
    } }; } });`;
      const manifest = {
        formatVersion: 4,
        kind: "plugin",
        profile: "agent-v1",
        agent: {
          apiVersion: 1,
          runtime: "node",
          modules: ["runtime.mjs"],
          engines: { pi },
          assets: ["helper.mjs", "late.mjs"],
        },
        id: pluginId,
        name: "Agent package verification",
        description: "Agent runtime package fixture",
        version,
        apiVersion: 1,
        platform: "portable",
        format: "cjs",
        main: "main.js",
        targets: { desktop: { minAppVersion: "0.68.1" } },
        integrity: {
          "main.js": hash(code),
          "runtime.mjs": hash(runtimeSource),
          "helper.mjs": hash(helperSource),
          "late.mjs": hash(helperSource),
        },
      };
      const zip = new AdmZip();
      for (const [name, content] of Object.entries({
        "manifest.json": JSON.stringify(manifest),
        "main.js": code,
        "runtime.mjs": runtimeSource,
        "helper.mjs": helperSource,
        "late.mjs": helperSource,
      }))
        zip.addFile(pluginId + "/" + name, Buffer.from(content));
      const archive = join(profile, "agent-plugin-" + version + ".zip");
      zip.writeZip(archive);
      await updates.stageZip(archive);
      await updates.apply(pluginId, async () => true);
      const artifact = await readPluginPackage(installedRoot, "0.68.1");
      assert.equal(artifact.manifest.version, version);
      const definition = evaluateDesktopPluginPackage(
        artifact,
        { "@tau/plugins": { definePlugin } },
        "0.68.1"
      );
      const host = new PluginHost({
        workspaceId: "package-library",
        storage: createMemoryStorage(),
        agentExtensions: directory,
      });
      cleanup.push(() => host.dispose());
      host.registerTrusted(definition);
      await host.enable(pluginId);
      return host;
    };
    const installation = JSON.parse(
      readFileSync(join(desktop, "output/pi-ecosystem/installation.json"), "utf8")
    );
    const extensionPaths = installation.resolved.extensions
      .filter(resource => resource.enabled && resource.metadata.origin === "package")
      .map(resource => resource.path);
    assert(extensionPaths.length > 0);
    let previous;
    const retained = [];
    for (const version of ["1.0.0", "1.1.0"]) {
      const host = await install(version);
      const provider = directory.describe("package-library")[0];
      assert(provider);
      const progress = [];
      const candidate = await directory.prepare(
        provider,
        { extensionId: "example", revision: version, configuration: { extensionPaths } },
        {
          signal: new AbortController().signal,
          report: async value => {
            progress.push(value);
          },
        }
      );
      assert(progress.some(value => value.phase === "prepared" && value.revision === version));
      const artifact = await readPluginPackage(installedRoot, "0.68.1");
      const registration = await moduleCatalog.registerPackage({
        directory: installedRoot,
        manifest: artifact.manifest,
      });
      cleanup.push(() => registration.dispose());
      const reference = registration.modules.find(
        reference => reference.entry === candidate.runtimeModule.entry
      );
      assert(reference);
      const lease = moduleCatalog.acquire(reference);
      cleanup.push(() => lease.dispose());
      const prepared = {
        entry: lease.entry,
        engines: lease.engines,
        bundle: { ...candidate, runtimeModule: lease.reference },
      };
      const actor = await start("installed-" + version, {}, [], prepared);
      const session = await actor.pending;
      cleanup.push(() => session.dispose());
      const ready = session.sessionManager
        .getEntries()
        .find(entry => entry.type === "custom" && entry.customType === "installed-plugin-runtime");
      assert(
        ready?.data.realSession &&
          ready.data.revision === version &&
          ready.data.assetRevision === version &&
          ready.data.pid === actor.pid()
      );
      assert(ready.data.tools.includes("fetch_content") && ready.data.tools.includes("subagent"));
      assert(
        ready.data.moduleReference.entry === candidate.runtimeModule.entry &&
          ready.data.moduleReference.revision === lease.reference.revision
      );
      retained.push({ actor, session, lease, version });
      await host.dispose();
      registration.dispose();
      assert.equal(directory.describe("package-library").length, 0);
      if (previous)
        await assert.rejects(
          directory.list(previous, {
            signal: new AbortController().signal,
            report: async () => {},
          }),
          error => error.code === "PROVIDER_REPLACED"
        );
      previous = provider;
    }
    report.checks.actualTauZipInstallActivatePrepareAndRuntime = true;
    report.checks.updatedTauPackageLoadsItsNewRevision = true;
    report.checks.installedAdapterContributesOriginalPublishedPiExtensions = true;
    await assert.rejects(install("1.2.0", "999.0.0"), /999\.0\.0/);
    assert.equal((await readPluginPackage(installedRoot, "0.68.1")).manifest.version, "1.1.0");
    report.checks.incompatiblePiUpdateKeepsInstalledVersionAndRunningActors = true;
    await updates.uninstall(pluginId);
    assert(!existsSync(installedRoot));
    assert.equal(directory.describe("package-library").length, 0);
    report.checks.actualTauPackageUninstallRemovesProviderAndFiles = true;
    await artifacts.collectUnused();
    for (const { session, lease, version } of retained) {
      assert(existsSync(lease.directory));
      await session.prompt("/artifact-late after-uninstall", {
        inputId: randomUUID(),
        expandPromptTemplates: true,
      });
      assert(
        session.sessionManager
          .getEntries()
          .some(
            entry =>
              entry.type === "custom" &&
              entry.customType === "artifact-late" &&
              entry.data.revision === version
          )
      );
    }
    report.checks.retainedActorsReadTheirOwnLazyCodeAfterUpdateAndUninstall = true;
    for (const { actor, session, lease } of retained) {
      await session.dispose();
      await actor.ended;
      lease.dispose();
    }
    await artifacts.collectUnused();
    assert(retained.every(({ lease }) => !existsSync(lease.directory)));
    report.checks.artifactsReclaimedOnlyAfterActualActorsExit = true;
    report.installation = {
      source: "development ZIP through real PluginUpdates transaction; local fixture",
      ecosystemInstallationRunId: installation.runId,
      versions: ["1.0.0", "1.1.0"],
      updaterUsesPinnedActors: true,
    };
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.errors.push(error.stack ?? String(error));
    console.error(error);
    process.exitCode = 1;
  } finally {
    for (const close of cleanup.reverse()) {
      try {
        await close();
      } catch (error) {
        report.errors.push(error.message);
        report.status = "failed";
        process.exitCode = 1;
      }
    }
    report.finishedAt = new Date().toISOString();
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
  }
}

if (process.versions.electron) await verify();
else await import("./verify-agent-runtime-modules-electron.mjs");
