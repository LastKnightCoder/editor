import assert from "node:assert/strict";
import { app, BrowserWindow, ipcMain } from "electron";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createAgentGitFixture } from "./agent-runtime-git-fixture.mjs";
import { verifyNativeSessionAdoption } from "./verify-agent-runtime-adoption.mjs";
import { verifyApplicationToolAssembly } from "./verify-agent-tool-assembly.mjs";
import { verifyApplicationOneShot } from "./verify-agent-one-shot.mjs";
import { verifyApplicationChildAssembly } from "./verify-agent-child-assembly.mjs";

app.on("window-all-closed", () => {});
async function verify() {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const output = join(desktop, "output/agent-runtime-author");
  mkdirSync(output, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), "tau-agent-author-app-"));
  process.env.TAU_AGENT_TEST_PROFILE = profile;
  const appDir = join(profile, ".editor");
  const workspace = join(profile, "workspace");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(appDir, { recursive: true });
  mkdirSync(join(profile, "electron"), { recursive: true });
  app.setPath("userData", join(profile, "electron"));
  app.setAppLogsPath(join(profile, "logs"));
  const report = {
    runId: process.env.TAU_AGENT_AUTHOR_RUN_ID,
    profile,
    startedAt: new Date().toISOString(),
    status: "running",
    checks: {},
    errors: [],
    modelCalls: 0,
    externalModel: false,
    fullApplicationIntegration: false,
    moduleReadinessFixture: true,
  };
  const existingVideoBinary = process.argv
    .find(arg => arg.startsWith("--yt-dlp-binary="))
    ?.slice(16);
  if (existingVideoBinary) {
    assert.equal(
      process.platform,
      "win32",
      "Explicit yt-dlp cache currently names the Windows binary"
    );
    const binary = readFileSync(resolve(existingVideoBinary));
    mkdirSync(join(appDir, "bin"), { recursive: true });
    copyFileSync(resolve(existingVideoBinary), join(appDir, "bin/yt-dlp.exe"));
    report.videoBinary = {
      source: "explicit-existing-executable-copy",
      sha256: createHash("sha256").update(binary).digest("hex"),
      downloadedByThisRun: false,
    };
    assert.equal(
      createHash("sha256")
        .update(readFileSync(join(appDir, "bin/yt-dlp.exe")))
        .digest("hex"),
      report.videoBinary.sha256
    );
  }
  const save = () =>
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  let window;
  let host;
  let db;
  let id;
  let server;
  let gitFixture;
  let publication;
  let foreignWindow;
  let foreignSession;
  let modelGate;
  try {
    save();
    const modelRef = { providerId: "author-fixture", modelId: "fixture" };
    server = createServer(async (request, response) => {
      try {
        let raw = "";
        for await (const part of request) raw += part;
        const body = JSON.parse(raw);
        assert.equal(body.model, modelRef.modelId);
        report.modelCalls++;
        if (modelGate && !modelGate.claimed && raw.includes(modelGate.marker)) {
          modelGate.claimed = true;
          modelGate.entered.resolve();
          await modelGate.release.promise;
        }
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        const base = {
          id: randomUUID(),
          object: "chat.completion.chunk",
          created: 1,
          model: modelRef.modelId,
        };
        const send = packet =>
          response.write("data: " + JSON.stringify({ ...base, ...packet }) + "\n\n");
        const user = [...body.messages].reverse().find(message => message.role === "user");
        const userText =
          typeof user?.content === "string"
            ? user.content
            : user?.content
                ?.filter(part => part.type === "text")
                .map(part => part.text)
                .join(" ");
        const requestedTool = userText?.startsWith("assembly-registry:")
          ? "session_assembly_write"
          : userText?.startsWith("oneshot-registry:")
            ? "one_shot_native_probe"
            : userText?.startsWith("managed-child-run:")
              ? "managed_child_native_probe"
              : undefined;
        if (requestedTool && body.messages.at(-1)?.role !== "tool") {
          send({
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
                        name: requestedTool,
                        arguments: JSON.stringify({ marker: userText }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
          send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
          response.end("data: [DONE]\n\n");
          return;
        }
        send({
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "author completed" },
              finish_reason: null,
            },
          ],
        });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
        send({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 } });
        response.end("data: [DONE]\n\n");
      } catch (error) {
        response.writeHead(500);
        response.end(error.message);
      }
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert(address && typeof address !== "string");
    writeFileSync(
      join(appDir, "setting.json"),
      JSON.stringify({
        database: { active: "author-check" },
        agentPermission: { mode: "bypass" },
        llmProviders: [
          {
            id: modelRef.providerId,
            name: "Author fixture",
            api: "openai-completions",
            apiKey: "fixture-not-secret",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [
              {
                id: "fixture",
                input: ["text"],
                contextWindow: 64000,
                maxTokens: 1024,
                reasoning: false,
              },
            ],
          },
        ],
      })
    );
    const source =
      process.argv.find(arg => arg.startsWith("--artifact="))?.slice(11) ??
      JSON.parse(
        readFileSync(join(desktop, "../../output/agent-extension-author/latest.json"), "utf8")
      ).artifact;
    assert.equal(typeof source, "string", "A built author ZIP is required");
    report.artifact = source;
    const application = await import(
      pathToFileURL(join(desktop, "output/agent-runtime-application/application.cjs")).href
    );
    host = application.host;
    await application.resource.init();
    await application.usage.init();
    if (
      process.argv.includes("--tool-assembly-check") ||
      process.argv.includes("--one-shot-check") ||
      process.argv.includes("--managed-child-check")
    )
      await application.database.init();
    db = application.database.openDatabase("author-check", "normal");
    host.init();
    const pluginDirectory = join(appDir, "plugins");
    const version = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version;
    const updates = new application.PluginUpdates(pluginDirectory, version);
    await updates.initialize();
    const staged = await updates.stageZip(source);
    await updates.apply(staged.id, async () => true);
    const artifact = await application.readPluginPackage(join(pluginDirectory, staged.id), version);
    application.installAgentRuntimePackageIpc(pluginDirectory);
    ipcMain.handle("module-init:init-module", (_event, name) => ({
      success: name === "plugin-local",
    }));
    window = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    const page = join(profile, "renderer.html");
    writeFileSync(page, "<!doctype html><html><body>Author runtime verification</body></html>");
    await window.loadFile(page);
    await window.webContents.executeJavaScript(`(() => {
      const { ipcRenderer } = require('electron');
      window.electron = { platform: process.platform, invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args), on: (channel, fn) => ipcRenderer.on(channel, fn), off: (channel, fn) => ipcRenderer.off(channel, fn) };
      globalThis.faults = [];
      ipcRenderer.on('pi-session-runtime-error', (_event, payload) => faults.push(payload));
    })()`);
    await window.webContents.executeJavaScript(
      readFileSync(join(desktop, "output/agent-runtime-application/renderer.js"), "utf8") +
        "\n;void 0;"
    );
    await window.webContents.executeJavaScript(`(async () => {
      const api = TauAgentVerification;
      await api.dynamicExtensions.getState().initExtensions();
      globalThis.directory = new api.AgentExtensionDirectory();
      globalThis.agentServices = api.connectAgentServiceRenderer({ databaseName: 'author-check', workspaceId: 'author-workspace', services: api.desktopPluginServices });
      await agentServices.ready;
      globalThis.pluginHost = new api.PluginHost({ workspaceId: 'author-workspace', storage: api.createMemoryStorage(), services: api.desktopPluginServices, agentExtensions: { runtime: api.preparePluginAgentRuntime, expose: (owner, reference, definition) => agentServices.directory.expose(owner, reference, definition), register: (owner, provider) => directory.register(owner, provider) } });
      globalThis.binding = api.bindAgentExtensions('author-check', 'author-workspace', directory, () => agentServices.ready);
      const artifact = ${JSON.stringify(artifact)};
      api.registerPluginPackage(pluginHost, artifact.manifest, async () => artifact, async () => ({ '@tau/plugins': { definePlugin: api.definePlugin } }));
      await pluginHost.enable(${JSON.stringify(staged.id)});
    })()`);
    gitFixture = createAgentGitFixture(profile);
    publication = application.publicationGitService.register(
      window.webContents.id,
      gitFixture.plan,
      new AbortController().signal
    );
    await window.webContents.executeJavaScript(
      `pluginHost.executeCommand(${JSON.stringify(staged.id + ":configure")}, ${JSON.stringify({ git: { publicationId: publication.id, remote: gitFixture.url } })})`
    );
    report.checks.actualAuthorZipInstalledAndActivatedInRenderer = true;
    report.rendererBootstrap = "actual-dynamic-extensions";
    id = randomUUID();
    const created = await window.webContents.executeJavaScript(
      `TauAgentVerification.piSessionCreate(${JSON.stringify(id)}, ${JSON.stringify({ databaseName: "author-check", scope: "author-runtime", cwd: workspace, modelRef, retryMaxRetries: 0, persist: true })})`
    );
    assert.equal(created.ok, true, created.error);
    const prompted = await window.webContents.executeJavaScript(
      `require('electron').ipcRenderer.invoke('pi-session:prompt', ${JSON.stringify({ sessionId: id, text: "Run the independently built author module." })})`
    );
    assert.equal(prompted.ok, true, prompted.error);
    const file = join(appDir, "sessions/author-check", created.sessionFile);
    const entries = readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(line => JSON.parse(line));
    const marker = entries.find(
      entry => entry.type === "custom" && entry.customType === "author-package-runtime"
    );
    assert.equal(marker?.data?.gitPublished, true);
    report.gitPublication = gitFixture.verify();
    report.checks.realNativeModulePublishesActualHostSnapshotThroughGit = true;
    const extensions = await window.webContents.executeJavaScript(`(async () => {
      const provider = directory.describe('author-workspace')[0];
      if (!provider) throw new Error('Author provider is missing');
      return directory.list(provider, { signal: new AbortController().signal, report: async () => {} });
    })()`);
    foreignWindow = new BrowserWindow({ show: false });
    foreignSession = randomUUID();
    const wrongOwner = await host.create(foreignWindow.webContents, {
      sessionId: foreignSession,
      databaseName: "author-check",
      scope: "author-foreign-owner",
      cwd: workspace,
      modelRef,
      persist: false,
      retryMaxRetries: 0,
      extensions,
    });
    assert.equal(wrongOwner.ok, false, "Another window published the original owner's snapshot");
    assert.match(wrongOwner.error, /不属于当前窗口/);
    assert.equal(gitFixture.verify().commit, report.gitPublication.commit);
    await host.dispose(foreignSession);
    foreignSession = undefined;
    foreignWindow.destroy();
    foreignWindow = undefined;
    report.checks.foreignWindowCannotRetargetOriginalPublication = true;
    assert.equal(marker?.data?.answer, 42);
    assert.match(readFileSync(join(workspace, marker.data.markdownFile), "utf8"), /真实链接/);
    assert.match(
      readFileSync(join(workspace, marker.data.markdownHtml), "utf8"),
      /href="https:\/\/example.com"/
    );
    assert.equal(
      readFileSync(join(workspace, marker.data.customCodecFile), "utf8").trim(),
      "original-closure:同步闭包"
    );
    report.checks.markdownRunsInActualRendererWithOriginalSynchronousCodecClosure = true;
    assert.equal(marker?.data?.compilerFile, "compiled.css");
    assert.match(readFileSync(join(workspace, marker.data.compilerFile), "utf8"), /width:\s*37px/);
    report.checks.nativeModuleInvokesActualApplicationCompilerAndSavesArtifact = true;
    assert.equal(marker?.data?.mediaFile, "converted.wav");
    const media = readFileSync(join(workspace, marker.data.mediaFile));
    assert.equal(media.subarray(0, 4).toString(), "RIFF");
    assert.equal(media.subarray(8, 12).toString(), "WAVE");
    assert(marker.data.mediaProgress > 0);
    report.checks.realMediaCompilerTransfersBinaryInputOutputAndProgress = true;
    assert(marker.data.videoProbeRequests >= 3);
    report.checks.realVideoExtractorConcurrentProbesCaptionsAndCancellation = true;
    assert.equal(marker?.data?.reference.entry, "agent/runtime.mjs");
    assert.equal(marker?.data?.reference.pluginId, staged.id);
    assert(
      entries.some(
        entry =>
          entry.type === "message" &&
          entry.message?.role === "assistant" &&
          entry.message.content.some(
            block => block.type === "text" && block.text === "author completed"
          )
      )
    );
    assert(report.modelCalls > 0);
    report.checks.authorRuntimeAndUnicodeAssetExecuteInRealPi = true;
    report.sessionFile = file;
    if (process.argv.includes("--submission-check")) {
      const captured = await window.webContents.executeJavaScript(
        `require('electron').ipcRenderer.invoke('pi-session:control-context', ${JSON.stringify({ sessionId: id })})`
      );
      assert.equal(captured.ok, true, captured.error);
      const identity = Object.fromEntries(
        Object.entries(captured.context).filter(([key]) => key !== "revision")
      );
      const operate = async (
        method,
        payload,
        execution = { ...identity, requestId: randomUUID() }
      ) => {
        const outcome = await window.webContents.executeJavaScript(
          `require('electron').ipcRenderer.invoke('pi-session:operate', ${JSON.stringify({
            sessionId: id,
            operation: {
              domain: "session",
              method,
              payloadVersion: { major: 1, minor: 0 },
              payload,
            },
            execution,
          })})`
        );
        assert.equal(outcome.ok, true, JSON.stringify(outcome.failure ?? outcome.error));
        return outcome.value;
      };
      await window.webContents.executeJavaScript(`(() => {
        window.submissionUpdates = [];
        window.submissionListener = (_event, packet) => {
          if (packet.sessionId === ${JSON.stringify(id)}) window.submissionUpdates.push(packet.update);
        };
        require('electron').ipcRenderer.on('pi-session-submission', window.submissionListener);
      })()`);
      modelGate = {
        marker: "author-public-submit-hold-" + randomUUID(),
        entered: Promise.withResolvers(),
        release: Promise.withResolvers(),
        claimed: false,
      };
      const rootInputId = randomUUID();
      const rootExecution = { ...identity, requestId: randomUUID(), inputId: rootInputId };
      const receipt = await operate(
        "submit",
        { inputId: rootInputId, text: modelGate.marker, attachments: [], delivery: "normal" },
        rootExecution
      );
      assert.equal(receipt.disposition, "accepted");
      assert.equal(receipt.requestId, rootExecution.requestId);
      await modelGate.entered.promise;
      const pending = await operate("submission-status", { targetRequestId: receipt.requestId });
      assert.equal(pending.terminal, false);
      assert.equal(pending.delivered, true);
      assert.equal(typeof pending.receipt.runId, "string");
      report.checks.submitReceiptReturnsWhileActualModelRequestIsStillHeld = true;
      const submitQueued = async () => {
        const inputId = randomUUID(),
          execution = { ...identity, requestId: randomUUID(), inputId };
        const receipt = await operate(
          "submit",
          {
            inputId,
            text: "identical queued input",
            attachments: [],
            delivery: "followUp",
            targetRunId: pending.receipt.runId,
          },
          execution
        );
        await window.webContents.executeJavaScript(`new Promise(resolve => {
          const matches = update => update.receipt.requestId === ${JSON.stringify(receipt.requestId)} && update.state === 'queued';
          if (window.submissionUpdates.some(matches)) { resolve(); return; }
          const listener = (_event, packet) => { if (packet.sessionId === ${JSON.stringify(id)} && matches(packet.update)) {
            require('electron').ipcRenderer.removeListener('pi-session-submission', listener); resolve();
          } };
          require('electron').ipcRenderer.on('pi-session-submission', listener);
        })`);
        return { receipt, inputId };
      };
      const keep = await submitQueued(),
        canceled = await submitQueued();
      const canceledOutcome = await operate("cancel", {
        targetRequestId: canceled.receipt.requestId,
      });
      assert.equal(canceledOutcome.target.state, "canceled");
      assert.equal(canceledOutcome.target.delivered, false);
      modelGate.release.resolve();
      const [rootResult, keepResult] = await Promise.all([
        operate("submission-wait", { targetRequestId: receipt.requestId }),
        operate("submission-wait", { targetRequestId: keep.receipt.requestId }),
      ]);
      assert.equal(rootResult.state, "completed");
      assert.equal(keepResult.state, "completed");
      assert.equal(keepResult.delivered, true);
      const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(JSON.parse);
      const delivered = lines.flatMap(entry =>
        entry.type === "message" && entry.message.role === "user" ? [entry.message.inputId] : []
      );
      assert(delivered.includes(rootInputId));
      assert(delivered.includes(keep.inputId));
      assert(!delivered.includes(canceled.inputId));
      report.checks.directedCancelPreservesSameTextInputThroughRendererIpcAndSessionFile = true;
      const callsBeforeNativeCommand = report.modelCalls;
      const native = await operate("prompt", {
        text: "/author-submit-checks",
        expandPromptTemplates: true,
      });
      assert.equal(native.disposition, "handled");
      const proof = JSON.parse(readFileSync(join(workspace, "submission-service.json"), "utf8"));
      assert.equal(proof.status, "passed", proof.error);
      assert.equal(proof.sameRequestReplayedOnce, true);
      assert.equal(proof.originalCommandObservedCancel, true);
      assert.equal(proof.nativeFailurePreserved, true);
      assert.equal(proof.originalNativeDialogClosedByDirectedCancel, true);
      assert(proof.observedUpdates > 0);
      assert.equal(
        report.modelCalls,
        callsBeforeNativeCommand,
        "Native control commands unexpectedly reached the model"
      );
      report.submissions = {
        root: rootResult,
        kept: keepResult,
        canceled: canceledOutcome.target,
        nativeService: proof,
      };
      report.checks.installedSdkSessionServiceExecutesRealNativeCommandReplayCancelAndFailure = true;
      await window.webContents.executeJavaScript(
        `(() => { require('electron').ipcRenderer.removeListener('pi-session-submission', window.submissionListener); })()`
      );
    }
    const serviceStress = process.argv.includes("--service-stress");
    if (serviceStress || process.argv.includes("--service-lifecycle")) {
      const captured = await window.webContents.executeJavaScript(
        `require('electron').ipcRenderer.invoke('pi-session:control-context', ${JSON.stringify({ sessionId: id })})`
      );
      assert.equal(captured.ok, true, captured.error);
      const { revision, ...identity } = captured.context;
      assert.equal(typeof revision, "string");
      const operate = async (operation, overrides = {}) => {
        const execution = {
          ...identity,
          requestId: randomUUID(),
          inputId: randomUUID(),
          ...overrides,
        };
        const outcome = await window.webContents.executeJavaScript(
          `require('electron').ipcRenderer.invoke('pi-session:operate', ${JSON.stringify({ sessionId: id, operation, execution })})`
        );
        if (outcome.ok) assert.deepEqual(outcome.execution, execution);
        return outcome;
      };
      const modelCallsBeforeCommands = report.modelCalls;
      if (serviceStress) {
        const listTools = {
          domain: "tools",
          method: "list",
          payloadVersion: { major: 1, minor: 0 },
          payload: null,
        };
        const before = await operate(listTools);
        assert.equal(before.ok, true, before.error);
        const staleProcess = await operate(listTools, { generation: "previous-physical-process" });
        assert.equal(staleProcess.ok, false);
        assert.equal(staleProcess.failure.code, "RUNTIME_REPLACED");
        assert.equal(staleProcess.failure.executionState, "not-started");
        const staleSession = await operate(listTools, { epoch: "previous-logical-context" });
        assert.equal(staleSession.ok, false);
        assert.equal(staleSession.failure.code, "SESSION_REPLACED");
        const staleHistory = await operate({
          domain: "tools",
          method: "set-active",
          payloadVersion: { major: 1, minor: 0 },
          payload: { names: [] },
          expectedRevision: "previous-history",
        });
        assert.equal(staleHistory.ok, false);
        assert.equal(staleHistory.failure.code, "HISTORY_CONFLICT");
        assert.equal(staleHistory.failure.executionState, "not-started");
        const wrongVersion = await operate({
          ...listTools,
          payloadVersion: { major: 2, minor: 0 },
        });
        assert.equal(wrongVersion.ok, false);
        assert.equal(wrongVersion.failure.code, "INCOMPATIBLE_PAYLOAD");
        const after = await operate(listTools);
        assert.equal(after.ok, true, after.error);
        assert.deepEqual(after.value, before.value);
        report.checks.explicitOperationIdentityAndRevisionFailuresDoNotMutateNativeTools = true;
        const input = { concurrentCalls: 64, cancelCalls: 24 };
        const pressureOutcome = await operate({
          domain: "session",
          method: "prompt",
          payloadVersion: { major: 1, minor: 0 },
          payload: {
            text: "/author-service-pressure " + JSON.stringify(input),
            expandPromptTemplates: true,
          },
        });
        assert.equal(pressureOutcome.ok, true, pressureOutcome.error);
        assert.equal(
          pressureOutcome.value.disposition,
          "handled",
          "Native extension command was not dispatched"
        );
        assert.equal(
          report.modelCalls,
          modelCallsBeforeCommands,
          "Native command was incorrectly sent to a model"
        );
        const pressure = JSON.parse(readFileSync(join(workspace, "service-pressure.json"), "utf8"));
        assert.equal(pressure.status, "passed", pressure.error);
        assert.equal(pressure.concurrentCalls, input.concurrentCalls);
        assert.equal(pressure.actualCanceledCallbacks, input.cancelCalls);
        assert(Number.isFinite(pressure.p95Ms) && pressure.p95Ms >= 0);
        report.serviceStress = { ...pressure };
        report.checks.nativePiCommandRunsConcurrentServicesAndObservedRendererCancellation = true;
      }
      report.serviceStress ??= {};
      const refreshed = await window.webContents.executeJavaScript(`(async () => {
        await pluginHost.disable(${JSON.stringify(staged.id)});
        await pluginHost.enable(${JSON.stringify(staged.id)});
        return pluginHost.executeCommand(${JSON.stringify(staged.id + ":references")}, null);
      })()`);
      const lifecycleOutcome = await operate({
        domain: "session",
        method: "prompt",
        payloadVersion: { major: 1, minor: 0 },
        payload: {
          text: "/author-service-lifecycle " + JSON.stringify(refreshed.markdownService),
          expandPromptTemplates: true,
        },
      });
      assert.equal(lifecycleOutcome.ok, true, lifecycleOutcome.error);
      assert.equal(lifecycleOutcome.value.disposition, "handled");
      assert.equal(report.modelCalls, modelCallsBeforeCommands);
      const lifecycle = JSON.parse(readFileSync(join(workspace, "service-lifecycle.json"), "utf8"));
      assert.equal(lifecycle.status, "passed", lifecycle.error);
      assert.equal(lifecycle.originalReferenceRejected, true);
      assert.notEqual(lifecycle.originalActivation, lifecycle.newActivation);
      assert.notEqual(lifecycle.oldGeneration, lifecycle.newGeneration);
      report.serviceStress.lifecycle = lifecycle;
      report.checks.nativeModuleKeepsOldReferenceAfterActualPluginDisableAndReenable = true;
      assert.equal(application.agentRendererServices.pendingCallCount, 0);
      assert.equal(await window.webContents.executeJavaScript("agentServices.pendingCallCount"), 0);
      report.checks.completedAndCanceledRendererServicePeersAreReleased = true;
    }
    if (process.argv.includes("--adoption-check")) {
      report.adoption = await verifyNativeSessionAdoption({
        application,
        window,
        modelRef,
        workspace,
      });
      report.checks.nativeSwitchAndForkAdoptActualCatalogAndDetachOldProjection = true;
    }
    await window.webContents.executeJavaScript(
      `pluginHost.unregister(${JSON.stringify(staged.id)})`
    );
    await updates.uninstall(staged.id);
    const retained = application.getAgentRuntimeModules().acquire(marker.data.reference);
    assert.deepEqual(
      JSON.parse(readFileSync(join(dirname(retained.entry), "插件 依赖/answer.json"), "utf8")),
      { answer: 42 }
    );
    retained.dispose();
    report.checks.actualAuthorResourcesRemainAfterUninstallWhileActorRuns = true;
    await host.dispose(id);
    id = undefined;
    assert.throws(
      () => application.getAgentRuntimeModules().acquire(marker.data.reference),
      error => error?.code === "MODULE_REVISION_UNAVAILABLE"
    );
    report.checks.lastReferenceReleasedAfterConfirmedProcessExit = true;
    if (process.argv.includes("--tool-assembly-check")) {
      report.toolAssembly = await verifyApplicationToolAssembly({
        application,
        window,
        modelRef,
        workspace,
      });
      report.checks.realRendererToolSnapshotsReassembleBeforeTargetNativeReadiness = true;
    }
    if (process.argv.includes("--one-shot-check")) {
      report.oneShot = await verifyApplicationOneShot({
        application,
        window,
        modelRef,
        workspace,
        modelCalls: () => report.modelCalls,
        record: value => {
          report.oneShot = value;
          save();
        },
      });
      report.checks.oneShotUsesActualPiExtensionAndNativeCompletionWithoutPolling = true;
    }
    if (process.argv.includes("--managed-child-check")) {
      report.childAssembly = await verifyApplicationChildAssembly({
        application,
        window,
        modelRef,
        workspace,
        record: value => {
          report.childAssembly = value;
          save();
        },
      });
      report.checks.managedNativeChildrenInheritPinnedSnapshotsBeforeReadiness = true;
    }
    assert.deepEqual(await window.webContents.executeJavaScript("faults"), []);
    await window.webContents.executeJavaScript(
      "(async () => { binding.dispose(); directory.dispose(); await pluginHost.dispose(); await agentServices.dispose(); })()"
    );
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.errors.push(error instanceof Error ? error.stack : String(error));
  } finally {
    modelGate?.release.resolve();
    try {
      if (id) await host?.dispose(id);
      if (foreignSession) await host?.dispose(foreignSession);
    } catch (error) {
      report.errors.push(error.message);
    }
    window?.destroy();
    foreignWindow?.destroy();
    db?.close();
    publication?.dispose();
    gitFixture?.dispose();
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    report.finishedAt = new Date().toISOString();
    save();
    console.log(JSON.stringify(report, null, 2));
  }
  return report.status === "passed" && !report.errors.length ? 0 : 1;
}
void app
  .whenReady()
  .then(verify)
  .then(
    code => app.exit(code),
    error => {
      console.error(error);
      app.exit(1);
    }
  );
