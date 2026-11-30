import assert from "node:assert/strict";
import { ipcMain } from "electron";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import AdmZip from "adm-zip";

/** Actual renderer SDK -> production package IPC -> PiSessionHost -> utilityProcess. */
export async function verifyApplicationPlugin({
  application,
  desktop,
  appDir,
  profile,
  workspace,
  window,
  modelRef,
  live,
  invoke,
  checks,
}) {
  const pluginId = "fixture.renderer-agent";
  const rendererPage = join(profile, "plugin-runtime.html");
  writeFileSync(
    rendererPage,
    "<!doctype html><html><body>Plugin runtime verification</body></html>"
  );
  await window.loadFile(rendererPage);
  assert.equal(
    await window.webContents.executeJavaScript(
      "isSecureContext && typeof crypto.randomUUID === 'function'"
    ),
    true
  );
  const pluginDirectory = join(appDir, "plugins");
  application.installAgentRuntimePackageIpc(pluginDirectory);
  // The harness already installed the real package handlers; only module readiness is a fixture.
  ipcMain.handle("module-init:init-module", (_event, name) => ({
    success: name === "plugin-local",
    error: name === "plugin-local" ? undefined : "Unknown verification module",
  }));
  const version = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version;
  const updates = new application.PluginUpdates(pluginDirectory, version);
  await updates.initialize();
  const hash = text => createHash("sha256").update(text).digest("hex");
  const runtime = `export default { apiVersion: 1, configure(ctx) {
    const pi = ctx.native.use({ id: 'tau.engine.pi', major: 1, minMinor: 0, is: value => !!value?.sdk?.AgentSession });
    ctx.register(pi.contributeResources({ extensionFactories: [api => {
      api.registerTool({ name: 'plugin_version', description: 'Report installed plugin version', parameters: { type: 'object', properties: {}, additionalProperties: false },
        async execute() { const { version } = await import('./late.mjs'); return { content: [{ type: 'text', text: version }], details: { version } }; } });
    }] }));
    ctx.register(pi.onSessionReady(({ session }) => session.sessionManager.appendCustomEntry('renderer-plugin-runtime', {
      version: ctx.bundle.revision, reference: ctx.bundle.runtimeModule, native: session instanceof pi.sdk.AgentSession, pid: process.pid
    })));
  } };`;
  async function install(pluginVersion) {
    const main = `module.exports.default = { id: ${JSON.stringify(pluginId)}, name: 'Renderer runtime fixture', version: ${JSON.stringify(pluginVersion)}, apiVersion: 1, create() { return {
      async activate(context) {
        const runtimeModule = await context.agentExtensions.runtime('runtime.mjs');
        const bundle = { providerId: 'pi', extensionId: 'installed', revision: ${JSON.stringify(pluginVersion)}, configurationRevision: 'fixture', source: {}, runtimeModule, contracts: [{ id: 'tau.engine.pi', major: 1, minMinor: 0 }], resources: [] };
        context.agentExtensions.register({ id: 'pi', async list() { return [bundle]; }, async prepare() { return bundle; } });
      }
    }; } };`;
    const files = {
      "main.js": main,
      "runtime.mjs": runtime,
      "late.mjs": `export const version = ${JSON.stringify(pluginVersion)};`,
    };
    const manifest = {
      id: pluginId,
      name: "Renderer runtime fixture",
      version: pluginVersion,
      apiVersion: 1,
      formatVersion: 4,
      kind: "plugin",
      platform: "portable",
      profile: "agent-v1",
      format: "cjs",
      main: "main.js",
      agent: {
        apiVersion: 1,
        runtime: "node",
        modules: ["runtime.mjs"],
        assets: ["late.mjs"],
        engines: { pi: "1.5.2" },
      },
      targets: { desktop: { minAppVersion: "0.68.1" } },
      integrity: Object.fromEntries(
        Object.entries(files).map(([name, content]) => [name, hash(content)])
      ),
    };
    const archive = new AdmZip();
    for (const [name, content] of Object.entries({
      ...files,
      "manifest.json": JSON.stringify(manifest),
    }))
      archive.addFile(pluginId + "/" + name, Buffer.from(content));
    const zip = join(profile, "renderer-agent-" + pluginVersion + ".zip");
    archive.writeZip(zip);
    await updates.stageZip(zip);
    await updates.apply(pluginId, async () => true);
    const artifact = await application.readPluginPackage(join(pluginDirectory, pluginId), version);
    await window.webContents.executeJavaScript(`installRuntimePlugin(${JSON.stringify(artifact)})`);
  }
  await window.webContents.executeJavaScript(`(() => {
    const { ipcRenderer } = require('electron');
    window.electron = { platform: process.platform, invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args), on: (channel, fn) => ipcRenderer.on(channel, fn), off: (channel, fn) => ipcRenderer.off(channel, fn) };
    globalThis.pluginApprovals = [];
    globalThis.pluginRuntimeFaults = [];
    ipcRenderer.on('pi-session-runtime-error', (_event, value) => pluginRuntimeFaults.push(value));
    ipcRenderer.on('pi-session-interactions', (_event, value) => {
      for (const approval of value.approvals) if (approval.toolName === 'plugin_version') {
        pluginApprovals.push(approval);
        void ipcRenderer.invoke('pi-session:approve-tool', { sessionId: value.sessionId, requestId: approval.requestId, choice: 'allow' });
      }
    });
  })()`);
  await window.webContents.executeJavaScript(
    readFileSync(join(desktop, "output/agent-runtime-application/renderer.js"), "utf8") +
      "\n;void 0;"
  );
  await window.webContents.executeJavaScript(`(() => {
    const api = TauAgentVerification;
    globalThis.runtimeDirectory = new api.AgentExtensionDirectory();
    globalThis.runtimePluginHost = new api.PluginHost({ workspaceId: 'renderer-workspace', storage: api.createMemoryStorage(), agentExtensions: {
      runtime: api.preparePluginAgentRuntime,
      register: (owner, provider) => runtimeDirectory.register(owner, provider)
    } });
    globalThis.runtimeBinding = api.bindAgentExtensions('application-check', 'renderer-workspace', runtimeDirectory);
    globalThis.installRuntimePlugin = async artifact => {
      api.registerPluginPackage(runtimePluginHost, artifact.manifest, async () => artifact, async () => ({}));
      await runtimePluginHost.enable(artifact.manifest.id);
    };
    globalThis.createRuntimeSession = (id, options) => api.piSessionCreate(id, options);
  })()`);
  const sessions = [];
  for (const pluginVersion of ["1.0.0", "1.1.0"]) {
    await install(pluginVersion);
    const id = randomUUID();
    const created = await window.webContents.executeJavaScript(
      `createRuntimeSession(${JSON.stringify(id)}, ${JSON.stringify({
        databaseName: "application-check",
        scope: "renderer-plugin-" + pluginVersion,
        cwd: workspace,
        modelRef,
        systemPrompt: "HOST_BASE",
        interactive: true,
        retryMaxRetries: 0,
      })})`
    );
    assert.equal(created.ok, true, created.error);
    live.add(id);
    const file = join(appDir, "sessions/application-check", created.sessionFile);
    sessions.push({ id, file, version: pluginVersion });
    await window.webContents.executeJavaScript(
      `runtimePluginHost.unregister(${JSON.stringify(pluginId)})`
    );
  }
  await updates.uninstall(pluginId);
  const readEntries = file =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(line => JSON.parse(line));
  for (const session of sessions) {
    const answer = await invoke("pi-session:prompt", {
      sessionId: session.id,
      text: "plugin-runtime-check",
    });
    assert.equal(answer.ok, true, answer.error);
    const entries = readEntries(session.file);
    const marker = entries.find(
      entry => entry.type === "custom" && entry.customType === "renderer-plugin-runtime"
    );
    assert.equal(marker?.data?.version, session.version);
    assert.equal(marker?.data?.native, true);
    assert.equal(marker?.data?.reference.entry, "runtime.mjs");
    assert.equal(marker?.data?.reference.pluginId, pluginId);
    assert.notEqual(marker?.data?.reference.revision, session.version);
    assert(
      entries.some(
        entry =>
          entry.type === "message" &&
          entry.message?.role === "toolResult" &&
          entry.message.toolName === "plugin_version" &&
          !entry.message.isError &&
          entry.message.content.some(block => block.text === session.version)
      )
    );
  }
  checks.rendererInstalledPluginPreparesLogicalModuleReference = true;
  checks.rendererSessionAutomaticallyAssemblesWorkspaceExtensions = true;
  checks.productActorsKeepOriginalLazyImportsAfterUpdateAndUninstall = true;
  assert.equal(await window.webContents.executeJavaScript("pluginApprovals.length > 0"), true);
  checks.pluginNativeToolsUseExistingProductApproval = true;
  const parent = sessions[0];
  assert(parent);
  const delegated = await invoke("pi-session:prompt", {
    sessionId: parent.id,
    text: "managed-child after-plugin-uninstall",
  });
  assert.equal(delegated.ok, true, delegated.error);
  const parentId = readEntries(parent.file)[0].id;
  const child = application.host
    .subagents()
    .snapshot(window.webContents)
    .agents.find(view => JSON.parse(view.agent.parentKey)[1] === parentId);
  assert(child, "No managed child was created from the retained plugin actor");
  const childFile = join(
    appDir,
    "subagents",
    hash(child.agent.parentKey),
    child.agent.agentId + ".jsonl"
  );
  const childMarker = readEntries(childFile).find(
    entry => entry.type === "custom" && entry.customType === "renderer-plugin-runtime"
  );
  assert.equal(childMarker?.data?.version, parent.version);
  assert.equal(childMarker?.data?.native, true);
  checks.productChildRetainsParentPluginRevisionAfterProducerRemoval = true;
  assert.deepEqual(await window.webContents.executeJavaScript("pluginRuntimeFaults"), []);
  checks.pluginActorsNoRuntimeFaults = true;
  await window.webContents.executeJavaScript(
    "runtimeBinding.dispose(); runtimeDirectory.dispose(); runtimePluginHost.dispose()"
  );
}
