import assert from "node:assert/strict";
import { app, BrowserWindow, utilityProcess, ipcMain } from "electron";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:http";
import { piExtensionPackage } from "./pi-extension-package.mjs";

app.on("window-all-closed", () => {});
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(desktop, "output/pi-extension");
mkdirSync(output, { recursive: true });
const backendLog = join(output, "backend.log");
writeFileSync(backendLog, "");
const runtimeLog = join(output, "runtime.log");
writeFileSync(runtimeLog, "");
const profile = mkdtempSync(join(tmpdir(), "tau-pi-adapter-"));
app.setPath("userData", join(profile, "electron"));
app.setAppLogsPath(join(profile, "logs"));
const report = {
  runId: process.env.TAU_PI_VERIFICATION_RUN_ID,
  startedAt: new Date().toISOString(),
  profile,
  status: "running",
  checks: {},
  errors: [],
  fullApplicationIntegration: false,
  moduleReadinessFixture: true,
  externalModel: false,
  fixtureHostVersion: piExtensionPackage.minimumHostVersion,
  backendLog,
  runtimeLog,
};
const save = () => writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2));
const stage = value => {
  report.stage = value;
  save();
  console.log("[pi-adapter] " + value);
};
const cleanup = [];
const limit = setTimeout(() => {
  report.errors.push({ message: "Verification observation timed out" });
  report.status = "failed";
  save();
  app.exit(1);
}, 600000);
async function waitFor(read, label, milliseconds = 120000) {
  const start = Date.now();
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() - start > milliseconds) throw new Error("Verification timeout: " + label);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function verify() {
  try {
    stage("install-tau-zip");
    const bundles = join(desktop, "output/agent-runtime-process");
    const load = name => import(pathToFileURL(join(bundles, name + ".mjs")).href);
    const { PluginUpdates, readPluginPackage } = await load("plugins");
    const { AgentArtifactStore } = await load("artifacts");
    const { AgentRuntimeModuleCatalog } = await load("catalog");
    const { RemotePiSession } = await load("session");
    const { PiSessionAccess } = await load("access");
    const { spawnElectronAgentRuntime } = await load("electron");
    const { PluginBackendManager, runBackendTool, terminateBackendChild, backendEnvironment } =
      await load("backend");
    const root = join(profile, "plugins"),
      pluginId = "tau.pi-extensions",
      directory = join(root, pluginId);
    const updates = new PluginUpdates(root, piExtensionPackage.minimumHostVersion);
    await assert.rejects(
      new PluginUpdates(join(profile, "unsupported-host"), "0.69.0").stageZip(
        piExtensionPackage.archive
      ),
      /0\.70\.0/
    );
    report.checks.desktopBeforeMinimumVersionRejectsPackage = true;
    const staged = await updates.stageZip(piExtensionPackage.archive);
    assert.equal(staged.id, pluginId);
    await updates.apply(pluginId, async () => true);
    const artifact = await readPluginPackage(directory, piExtensionPackage.minimumHostVersion);
    const artifacts = new AgentArtifactStore(join(profile, "artifacts"));
    const catalog = new AgentRuntimeModuleCatalog(artifacts);
    cleanup.push(
      () => artifacts.dispose(),
      () => catalog.dispose()
    );
    const registration = await catalog.registerPackage({ directory, manifest: artifact.manifest });
    cleanup.push(() => registration.dispose());
    const descriptor = {
      key: pluginId,
      manifest: artifact.manifest,
      workspaceId: null,
      cwd: directory,
      code: readFileSync(join(directory, artifact.manifest.backend.entry), "utf8"),
      digest: artifact.manifest.integrity[artifact.manifest.backend.entry],
    };
    const backends = new PluginBackendManager({
      authorized: async () => true,
      runTool: runBackendTool,
      terminate: terminateBackendChild,
      spawn: () => {
        const child = utilityProcess.fork(join(bundles, "backend-worker.mjs"), [], {
          cwd: directory,
          env: { ...backendEnvironment(), TAU_PI_EXTENSION_CACHE: join(profile, "cache") },
          stdio: "pipe",
          serviceName: "Tau actual Pi package installer",
        });
        child.stdout?.on("data", data => appendFileSync(backendLog, data.toString()));
        child.stderr?.on("data", data => appendFileSync(backendLog, data.toString()));
        return child;
      },
    });
    cleanup.push(() => backends.dispose());
    ipcMain.handle("pi-adapter-check:backend", (_event, method, input) =>
      backends.call(descriptor, method, input)
    );
    ipcMain.handle("get-home-dir", () => profile);
    const window = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    window.webContents.on("console-message", event => console.log("[pi-renderer]", event.message));
    cleanup.push(() => window.destroy());
    const page = join(profile, "renderer.html");
    writeFileSync(page, "<!doctype html><html><body>Pi adapter verification</body></html>");
    await window.loadFile(page);
    await window.webContents.executeJavaScript(`(() => {
      const { ipcRenderer } = require('electron');
      window.electron = { platform: process.platform, invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args), on: (channel, fn) => ipcRenderer.on(channel, fn), off: (channel, fn) => ipcRenderer.off(channel, fn) };
    })()`);
    await window.webContents.executeJavaScript(
      readFileSync(join(desktop, "output/agent-runtime-application/renderer.js"), "utf8") +
        "\n;void 0;"
    );
    const evaluate = async source => {
      const result = await window.webContents.executeJavaScript(`(async () => {
        try { return { value: await (0, eval)(${JSON.stringify(source)}) }; }
        catch (error) { const describe = value => ({ message: value.message, stack: value.stack, errors: value.errors?.map(describe) }); return { failure: describe(error) }; }
      })()`);
      if (result.failure) throw new Error(JSON.stringify(result.failure));
      return result.value;
    };
    await evaluate(`(async () => {
      const api = TauAgentVerification;
      globalThis.directory = new api.AgentExtensionDirectory();
      globalThis.host = new api.PluginHost({ workspaceId: 'adapter-library', storage: api.createMemoryStorage(), pages: { register: (_context, definition) => ({ id: definition.id, open: async () => {}, dispose() {} }) }, settings: { register: (_context, definition) => ({ id: definition.id, open: async () => {}, dispose() {} }) }, backend: () => ({ call: (method, input) => require('electron').ipcRenderer.invoke('pi-adapter-check:backend', method, input), subscribe: () => ({ dispose() {} }), getState: async () => ({ state: 'running' }) }), agentExtensions: { runtime: () => ({ ready: Promise.resolve(${JSON.stringify(registration.modules[0])}), dispose() {} }), register: (owner, provider) => directory.register(owner, provider) } });
      const artifact = ${JSON.stringify(artifact)};
      api.registerPluginPackage(host, artifact.manifest, async () => artifact, async () => api.sharedPluginModules);
      await host.enable(${JSON.stringify(pluginId)});
      globalThis.command = (name, input) => host.executeCommand(${JSON.stringify(pluginId + ":open")}, { ...input, action: name });
      globalThis.listBundles = async () => directory.list(directory.describe('adapter-library')[0], { signal: new AbortController().signal, report: async () => {} });
    })()`);
    assert.deepEqual(await evaluate("listBundles()"), []);
    report.checks.realTauZipInstalledAndPluginActivatedInRenderer = true;
    const request = async (spec, replace) => {
      const input = { operationId: randomUUID(), spec, ...(replace ? { replace } : {}) };
      await evaluate(`command('install', ${JSON.stringify(input)})`);
      const status = await waitFor(
        async () => {
          const value = await backends.call(descriptor, "status", {
            operationId: input.operationId,
          });
          return value.state === "running" ? undefined : value;
        },
        "actual package installation",
        240000
      );
      assert.equal(status.state, "completed", JSON.stringify(status));
      await evaluate(`command('apply', ${JSON.stringify(input)})`);
      return { ...status.package, selectionId: replace ?? input.operationId };
    };
    stage("install-original-public-npm");
    let web = await request("npm:pi-web-access@0.48.0");
    const subagents = await request("npm:pi-subagents@0.90.0");
    assert(web.summary.counts.extensions > 0);
    assert(subagents.summary.counts.extensions > 0);
    report.packages = [web, subagents].map(value => ({
      name: value.summary.name,
      version: value.summary.version,
      revision: value.revision,
    }));
    report.checks.realBackendInstallsBothPublishedPiPackages = true;
    stage("install-public-git-tag");
    web = await request(
      "git:https://github.com/nicobailon/pi-web-access.git@v0.48.0",
      web.selectionId
    );
    assert(web.summary.counts.extensions > 0);
    report.gitPackage = {
      source: web.summary.source,
      version: web.summary.version,
      revision: web.revision,
    };
    report.checks.realBackendClonesPublicGitTagAndReplacesNpmSelection = true;
    stage("native-worker-and-original-tools");
    const requests = [];
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      requests.push(body);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const packet = value =>
        res.write(
          "data: " +
            JSON.stringify({
              id: randomUUID(),
              object: "chat.completion.chunk",
              model: "fixture",
              ...value,
            }) +
            "\n\n"
        );
      const user = [...body.messages].reverse().find(message => message.role === "user");
      const text =
        typeof user?.content === "string"
          ? user.content
          : user?.content
              ?.filter(part => part.type === "text")
              .map(part => part.text)
              .join(" ");
      const toolName = text?.includes("web-check") ? "fetch_content" : "subagent";
      if (body.messages.at(-1)?.role !== "tool") {
        packet({
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: randomUUID(),
                    type: "function",
                    function: {
                      name: toolName,
                      arguments: JSON.stringify(
                        toolName === "fetch_content"
                          ? { url: "https://example.com", mode: "raw" }
                          : { action: "guide", options: { topic: "overview" } }
                      ),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        packet({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        packet({
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "compatibility completed" },
              finish_reason: "stop",
            },
          ],
        });
        packet({
          choices: [],
          usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 },
        });
      }
      res.end("data: [DONE]\n\n");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise(resolve => server.close(resolve)));
    const provider = {
      id: "adapter-fixture",
      api: "openai-completions",
      name: "Adapter verification",
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      apiKey: "fixture",
      models: [
        {
          id: "fixture",
          name: "Fixture",
          input: ["text"],
          reasoning: false,
          contextWindow: 64000,
          maxTokens: 512,
        },
      ],
    };
    const access = new PiSessionAccess();
    const sessions = new Map();
    const nativePrompts = [];
    ipcMain.handle("pi-session:terminal-input", async (_event, { sessionId, data }) => {
      try {
        await sessions.get(sessionId).terminalInput(data);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });
    ipcMain.handle(
      "pi-session:terminal-resize",
      async (_event, { sessionId, columns, rows, redraw }) => {
        try {
          await sessions.get(sessionId).resizeTerminal(columns, rows, redraw);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: error.message };
        }
      }
    );
    const start = async () => {
      const bundles = await evaluate("listBundles()");
      const leases = bundles.map(bundle => ({ bundle, ...catalog.acquire(bundle.runtimeModule) }));
      cleanup.push(() => {
        for (const lease of leases) lease.dispose();
      });
      const id = randomUUID(),
        cwd = join(profile, id);
      mkdirSync(cwd);
      mkdirSync(join(cwd, "agent"));
      writeFileSync(
        join(cwd, "agent/web-search.json"),
        JSON.stringify({ ssrf: { allowRanges: ["198.18.0.0/15"] } })
      );
      const session = await RemotePiSession.create({
        id,
        workspaceId: "adapter-library",
        cwd,
        agentDir: join(cwd, "agent"),
        access,
        tools: [],
        authorize: async () => undefined,
        systemPrompt: () => "Pi package verification",
        resolveWorkspace: (_target, previous) => previous,
        onAllocated: value => sessions.set(id, value),
        onTerminal: frame => {
          if (!window.isDestroyed())
            window.webContents.send("pi-session-terminal", { sessionId: id, frame });
        },
        onUiPrompt: (phase, event) => nativePrompts.push({ id, phase, event }),
        process: () =>
          spawnElectronAgentRuntime(join(desktop, "output/agent-runtime-process/worker.mjs"), {
            cwd,
            env: { ...process.env, HOME: profile, USERPROFILE: profile },
            name: "Pi package compatibility",
            onOutput: (_channel, data) => appendFileSync(runtimeLog, data),
          }),
        initialization: {
          providers: [provider],
          modelRef: { providerId: provider.id, modelId: "fixture" },
          authPath: join(cwd, "auth.json"),
          modelsPath: join(cwd, "models.json"),
          sessionDir: join(cwd, "sessions"),
          piSessionId: randomUUID(),
          initialMessages: [],
          modules: leases.map(lease => ({
            entry: lease.entry,
            bundle: lease.bundle,
            ...(lease.engines ? { engines: lease.engines } : {}),
          })),
        },
      });
      cleanup.push(() => session.dispose());
      return Object.assign(session, { verificationId: id });
    };
    const session = await start();
    assert(session.getActiveToolNames().includes("fetch_content"));
    assert(session.getActiveToolNames().includes("subagent"));
    await session.prompt("web-check", { inputId: randomUUID() });
    await session.prompt("subagent-guide-check", { inputId: randomUUID() });
    const toolResults = session.sessionManager
      .getEntries()
      .filter(entry => entry.type === "message" && entry.message?.role === "toolResult");
    writeFileSync(join(output, "tool-results.json"), JSON.stringify(toolResults, null, 2));
    assert(
      toolResults.some(
        entry =>
          entry.message.toolName === "fetch_content" &&
          !entry.message.isError &&
          JSON.stringify(entry.message.content).includes("Example Domain")
      )
    );
    assert(
      toolResults.some(entry => entry.message.toolName === "subagent" && !entry.message.isError)
    );
    report.checks.installedAdapterLoadsAndExecutesOriginalPublishedTools = true;
    stage("local-package-snapshot-and-real-terminal");
    const local = join(profile, "local-original-package");
    mkdirSync(local);
    writeFileSync(
      join(local, "package.json"),
      JSON.stringify({
        name: "pi-local-compatibility",
        version: "1.0.0",
        type: "module",
        pi: {
          extensions: ["./index.js"],
          skills: ["./skills"],
          prompts: ["./prompts"],
          themes: ["./themes"],
        },
      })
    );
    const localCode = version => `export default pi => {
      pi.on('session_start', (_event, ctx) => ctx.ui.setFooter(() => ({ render: () => ['PI COMPAT FOOTER ${version}'], invalidate() {} })));
      pi.registerCommand('adapter-marker', { description: 'Check original resource ownership', handler: async () => { pi.appendEntry('adapter-marker', { version: '${version}', pid: process.pid }); } });
      pi.registerCommand('adapter-select', { description: 'Check native terminal input', handler: async (_args, ctx) => { const choice = await ctx.ui.select('PI COMPAT CHOICE', ['First', 'Second']); pi.appendEntry('adapter-choice', { choice: choice ?? null }); } });
      pi.registerCommand('adapter-theme', { description: 'Check installed theme', handler: async (_args, ctx) => { pi.appendEntry('adapter-theme', { result: ctx.ui.setTheme('adapter-theme'), names: ctx.ui.getAllThemes().map(theme => theme.name) }); } });
    };`;
    mkdirSync(join(local, "skills/adapter-skill"), { recursive: true });
    mkdirSync(join(local, "prompts"));
    mkdirSync(join(local, "themes"));
    writeFileSync(
      join(local, "skills/adapter-skill/SKILL.md"),
      "---\nname: adapter-skill\ndescription: Verify an installed native skill\n---\nNative skill compatibility evidence.\n"
    );
    writeFileSync(
      join(local, "prompts/adapter-template.md"),
      "---\ndescription: Verify installed prompt expansion\n---\nweb-check ADAPTER_PROMPT_RESOURCE_EVIDENCE\n"
    );
    const theme = JSON.parse(
      readFileSync(
        join(
          desktop,
          "node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/dark.json"
        ),
        "utf8"
      )
    );
    theme.name = "adapter-theme";
    writeFileSync(join(local, "themes/adapter-theme.json"), JSON.stringify(theme));
    writeFileSync(join(local, "index.js"), localCode("v1"));
    const localPackage = await request(local);
    for (const kind of ["extensions", "skills", "prompts", "themes"])
      assert(localPackage.summary.counts[kind] > 0, kind);
    writeFileSync(join(local, "index.js"), localCode("v2"));
    const original = await start();
    await original.prompt("/adapter-template", {
      inputId: randomUUID(),
      expandPromptTemplates: true,
    });
    assert(
      requests.some(
        body =>
          JSON.stringify(body.messages).includes("ADAPTER_PROMPT_RESOURCE_EVIDENCE") &&
          JSON.stringify(body.messages).includes("adapter-skill")
      )
    );
    await original.prompt("/adapter-marker", {
      inputId: randomUUID(),
      expandPromptTemplates: true,
    });
    assert.equal(
      original.sessionManager
        .getEntries()
        .findLast(entry => entry.type === "custom" && entry.customType === "adapter-marker")?.data
        .version,
      "v1"
    );
    const localUpdated = await request(local, localPackage.selectionId);
    const updatedSession = await start();
    await updatedSession.prompt("/adapter-marker", {
      inputId: randomUUID(),
      expandPromptTemplates: true,
    });
    assert.equal(
      updatedSession.sessionManager
        .getEntries()
        .findLast(entry => entry.type === "custom" && entry.customType === "adapter-marker")?.data
        .version,
      "v2"
    );
    assert.notEqual(localUpdated.root, localPackage.root);
    report.checks.localSourcesCopiedBeforePublicationAndOldSessionKeepsOriginalCode = true;
    await evaluate(`(() => {
      const container = document.createElement('div'); container.style.cssText = 'width:1000px;height:600px'; document.body.append(container);
      globalThis.terminalErrors = [];
      globalThis.nativeTerminal = TauAgentVerification.connectPiTerminal(container, ${JSON.stringify(original.verificationId)}, error => terminalErrors.push(error.message));
      globalThis.screenText = () => { const buffer = nativeTerminal.terminal.buffer.active; return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString()).join(${JSON.stringify("\n")}); };
    })()`);
    await waitFor(
      () => evaluate("screenText().includes('PI COMPAT FOOTER v1')"),
      "real terminal full redraw"
    );
    await original.prompt("/adapter-theme", { inputId: randomUUID(), expandPromptTemplates: true });
    const installedTheme = original.sessionManager
      .getEntries()
      .findLast(entry => entry.type === "custom" && entry.customType === "adapter-theme");
    assert.equal(installedTheme.data.result.success, true);
    assert(installedTheme.data.names.includes("adapter-theme"));
    report.checks.installedSkillsPromptsAndThemesReachNativeRuntime = true;
    const selection = original.prompt("/adapter-select", {
      inputId: randomUUID(),
      expandPromptTemplates: true,
    });
    await waitFor(
      () => evaluate("screenText().includes('PI COMPAT CHOICE')"),
      "native selector renders into real xterm"
    );
    await evaluate("nativeTerminal.terminal.input(String.fromCharCode(13), true)");
    await selection;
    assert.equal(
      original.sessionManager
        .getEntries()
        .findLast(entry => entry.type === "custom" && entry.customType === "adapter-choice")?.data
        .choice,
      "First"
    );
    assert.deepEqual(await evaluate("terminalErrors"), []);
    await evaluate("nativeTerminal.dispose()");
    assert(nativePrompts.some(prompt => prompt.phase === "prompt-start"));
    assert(nativePrompts.some(prompt => prompt.phase === "prompt-end"));
    report.checks.realXtermReceivesFullNativeFooterSelectorAndKeyboardResponse = true;
    stage("installation-cancel-and-identity");
    const slowInstaller = join(profile, "slow-npm.mjs"),
      processMarker = join(profile, "install-processes.json");
    writeFileSync(
      slowInstaller,
      `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs'; const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }); writeFileSync(${JSON.stringify(processMarker)}, JSON.stringify([process.pid, child.pid])); setInterval(() => {}, 1000);`
    );
    const slow = {
      operationId: randomUUID(),
      workspaceId: "adapter-library",
      selectionId: "cancel-verification",
      spec: "npm:tau-cancel-verification",
      npmCommand: ["node", slowInstaller],
    };
    await backends.call(descriptor, "install", slow);
    await waitFor(() => existsSync(processMarker), "actual npm process and grandchild started");
    const installationProcesses = JSON.parse(readFileSync(processMarker, "utf8"));
    assert.equal(installationProcesses.length, 2);
    for (const pid of installationProcesses) assert.doesNotThrow(() => process.kill(pid, 0));
    const canceled = await backends.call(descriptor, "cancel", { operationId: slow.operationId });
    assert.equal(canceled.state, "canceled");
    await waitFor(
      () =>
        installationProcesses.every(pid => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        }),
      "canceled installation process tree actually exited"
    );
    const slowRoot = join(
      profile,
      "cache/installations",
      createHash("sha256").update(slow.operationId).digest("hex")
    );
    assert(!existsSync(join(slowRoot, "snapshot.json")));
    await assert.rejects(
      backends.call(descriptor, "install", { ...slow, spec: local }),
      /同一安装身份/
    );
    report.checks.cancelWaitsForActualNpmTreeExitAndPublishesNoPartialSnapshot = true;
    report.checks.replayedInstallationCannotReplaceOriginalSource = true;
    if (process.argv.includes("--stress")) {
      stage("concurrent-installation-and-long-session-stress");
      const inputs = Array.from({ length: 12 }, () => ({ operationId: randomUUID(), spec: local }));
      await Promise.all(
        inputs.map(input => evaluate(`command('install', ${JSON.stringify(input)})`))
      );
      const canceledInputs = inputs.filter((_, index) => index % 2 === 1);
      for (const input of canceledInputs)
        assert.equal(
          (await backends.call(descriptor, "cancel", { operationId: input.operationId })).state,
          "canceled"
        );
      const completed = await Promise.all(
        inputs
          .filter((_, index) => index % 2 === 0)
          .map(async input => {
            const result = await waitFor(async () => {
              const current = await backends.call(descriptor, "status", {
                operationId: input.operationId,
              });
              return current.state === "running" ? undefined : current;
            }, "queued concurrent installation");
            assert.equal(result.state, "completed", JSON.stringify(result));
            await evaluate(`command('apply', ${JSON.stringify(input)})`);
            return result.package;
          })
      );
      assert.equal(new Set(completed.map(value => value.root)).size, completed.length);
      for (const input of canceledInputs) {
        assert.equal(
          (await backends.call(descriptor, "status", { operationId: input.operationId })).state,
          "canceled"
        );
        assert(
          !existsSync(
            join(
              profile,
              "cache/installations",
              createHash("sha256").update(input.operationId).digest("hex"),
              "snapshot.json"
            )
          )
        );
      }
      const selectedLocal = (await evaluate("listBundles()")).filter(bundle =>
        completed.some(value => value.installationId === bundle.extensionId)
      );
      assert.equal(selectedLocal.length, 1);
      const before = original.sessionManager
        .getEntries()
        .filter(entry => entry.type === "custom" && entry.customType === "adapter-marker").length;
      const loops = 256;
      for (let index = 0; index < loops; index++)
        await original.prompt("/adapter-marker", {
          inputId: randomUUID(),
          expandPromptTemplates: true,
        });
      const markers = original.sessionManager
        .getEntries()
        .filter(entry => entry.type === "custom" && entry.customType === "adapter-marker");
      assert.equal(markers.length, before + loops);
      assert(markers.every(entry => entry.data.version === "v1"));
      report.stress = {
        submittedInstallations: inputs.length,
        canceledInstallations: canceledInputs.length,
        completedInstallations: completed.length,
        retainedNativeCommands: loops,
        survivingResourceVersion: "v1",
      };
      report.checks.parallelInstallsQueuedCancelsAndRepeatedNativeCommandsKeepOriginalResources = true;
    }
    stage("update-disable-uninstall-while-running");
    const updated = await request("npm:pi-web-access@0.48.0", web.selectionId);
    assert.notEqual(updated.installationId, web.installationId);
    const fresh = await start();
    assert(fresh.getActiveToolNames().includes("fetch_content"));
    await evaluate(
      `command('edit', ${JSON.stringify({ selectionId: updated.selectionId, enabled: false })})`
    );
    assert(
      !(await evaluate("listBundles()")).some(
        bundle => bundle.extensionId === updated.installationId
      )
    );
    await evaluate(`host.unregister(${JSON.stringify(pluginId)})`);
    await backends.stopPlugin(pluginId);
    await updates.uninstall(pluginId);
    assert(!existsSync(directory));
    await session.prompt("web-check-after-uninstall", { inputId: randomUUID() });
    const last = session.sessionManager
      .getEntries()
      .filter(entry => entry.type === "message" && entry.message?.role === "toolResult")
      .at(-1);
    assert.equal(last.message.isError, false);
    assert(JSON.stringify(last.message.content).includes("Example Domain"));
    report.checks.newInstallHasSeparateRevisionAndDisableChangesOnlyFutureSessions = true;
    report.checks.originalRunningSessionStillExecutesAfterAdapterUninstall = true;
    report.modelRequests = requests.length;
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.errors.push({ message: error.message, stack: error.stack });
    console.error(error);
  } finally {
    for (const dispose of cleanup.reverse())
      try {
        await dispose();
      } catch (error) {
        report.status = "failed";
        report.errors.push({ cleanup: error.message });
      }
    clearTimeout(limit);
    report.finishedAt = new Date().toISOString();
    save();
    console.log(JSON.stringify(report, null, 2));
    app.exit(report.status === "passed" ? 0 : 1);
  }
}
void app.whenReady().then(verify);
