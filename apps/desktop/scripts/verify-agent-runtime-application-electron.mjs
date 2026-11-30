import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { verifyApplicationPlugin } from "./agent-runtime-application-plugin-check.mjs";

app.on("window-all-closed", () => {});

async function verify() {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const output = join(desktop, "output/agent-runtime-application");
  const profile = mkdtempSync(join(tmpdir(), "tau-agent-application-"));
  process.env.TAU_AGENT_TEST_PROFILE = profile;
  const appDir = join(profile, ".editor");
  const workspace = join(profile, "workspace");
  mkdirSync(appDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(profile, "electron"), { recursive: true });
  app.setPath("userData", join(profile, "electron"));
  app.setAppLogsPath(join(profile, "logs"));
  const errors = [];
  const checks = {};
  const requests = [];
  let report = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    status: "running",
    profile,
    applicationHostIntegration: true,
    fullApplicationIntegration: false,
    externalModel: false,
  };
  let window;
  let host;
  let database;
  let db;
  const live = new Set();
  let failedOnce = false;
  let server;
  const required = (value, message) => {
    if (!value) throw new Error(message);
  };
  const save = () =>
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  const stage = name => {
    report = { ...report, stage: name, checks };
    save();
    console.log("[application-check] " + name);
  };
  async function bounded(promise, label) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Verification timeout: " + label)), 60000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  const packet = (response, value) => response.write("data: " + JSON.stringify(value) + "\n\n");
  async function invoke(channel, data) {
    const sender = window.webContents;
    let disconnected;
    const closed = new Promise((_resolve, reject) => {
      disconnected = () => reject(new Error("Verification renderer closed: " + channel));
    });
    sender.once("destroyed", disconnected);
    sender.once("render-process-gone", disconnected);
    try {
      return await bounded(
        Promise.race([
          sender.executeJavaScript(
            `require('electron').ipcRenderer.invoke(${JSON.stringify(channel)},${JSON.stringify(data)})`
          ),
          closed,
        ]),
        channel
      );
    } finally {
      sender.removeListener("destroyed", disconnected);
      sender.removeListener("render-process-gone", disconnected);
    }
  }
  function entries(file) {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(line => JSON.parse(line));
  }
  try {
    save();
    server = createServer(async (request, response) => {
      try {
        let raw = "";
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        const messages = body.messages.filter(
          message => message.role !== "system" && message.role !== "developer"
        );
        const last = messages.at(-1);
        const user = [...messages].reverse().find(message => message.role === "user");
        const text =
          typeof user?.content === "string"
            ? user.content
            : (user?.content
                ?.filter(block => block.type === "text")
                .map(block => block.text)
                .join(" ") ?? "");
        requests.push({
          prompt: text,
          nativeHook: body.messages.some(
            message =>
              typeof message.content === "string" &&
              message.content.includes("HOST_BASE") &&
              message.content.includes("NATIVE_MARKER")
          ),
          image: body.messages.some(
            message =>
              Array.isArray(message.content) &&
              message.content.some(block => block.type === "image_url")
          ),
        });
        if (text.includes("needs-retry") && !failedOnce) {
          failedOnce = true;
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: { message: "fixture retry failure" } }));
          return;
        }
        let tool;
        if (last?.role !== "tool") {
          if (text.includes("managed-child"))
            tool = {
              name: "spawn_agent",
              args: {
                title: "Verification child",
                mode: "sync",
                message: "child task: produce a short answer",
              },
            };
          else if (text.includes("app-write"))
            tool = {
              name: "app_write",
              args: {
                value: text.includes("wait") ? "wait" : text.includes("deny") ? "deny" : "saved",
              },
            };
          else if (text.includes("host-question"))
            tool = {
              name: "ask-question",
              args: {
                questions: [
                  {
                    id: "choice",
                    question: "Choose",
                    type: "single",
                    options: [{ label: "Yes", value: "yes" }],
                  },
                ],
              },
            };
          else if (text.includes("ecosystem-fetch"))
            tool = { name: "fetch_content", args: { url: "https://example.com", mode: "raw" } };
          else if (text.includes("plugin-runtime-check"))
            tool = { name: "plugin_version", args: {} };
        }
        const base = {
          id: randomUUID(),
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
        };
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        packet(response, {
          ...base,
          choices: [
            {
              index: 0,
              delta: tool
                ? {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: randomUUID(),
                        type: "function",
                        function: { name: tool.name, arguments: JSON.stringify(tool.args) },
                      },
                    ],
                  }
                : { role: "assistant", content: "completed" },
              finish_reason: null,
            },
          ],
        });
        packet(response, {
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
        });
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
    required(address && typeof address !== "string", "Model server has no port");
    const modelRef = { providerId: "application-fixture", modelId: "fixture" };
    writeFileSync(
      join(appDir, "setting.json"),
      JSON.stringify({
        llmProviders: [
          {
            id: modelRef.providerId,
            name: "Application fixture",
            api: "openai-completions",
            apiKey: "fixture-not-secret",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [
              {
                id: modelRef.modelId,
                reasoning: false,
                input: ["text", "image"],
                contextWindow: 64000,
                maxTokens: 1024,
              },
            ],
          },
        ],
        agentPermission: { mode: "manual" },
      })
    );
    const fixture = join(profile, "native-fixture");
    mkdirSync(fixture, { recursive: true });
    writeFileSync(
      join(fixture, "package.json"),
      JSON.stringify({
        name: "@tau/application-pi-fixture",
        version: "1.0.0",
        pi: { extensions: ["index.ts"] },
      })
    );
    writeFileSync(
      join(fixture, "index.ts"),
      `import { existsSync, writeFileSync } from 'node:fs'; import { join } from 'node:path'; export default function(pi) { pi.on('input', event => event.text === 'DISPLAY-SAME' ? { action: 'transform', text: 'MODELED-DUPLICATE' } : undefined); pi.on('before_agent_start', event => ({ systemPrompt: event.systemPrompt + '\\nNATIVE_MARKER' })); pi.on('session_start', async (_event, ctx) => { if (existsSync(join(ctx.cwd, 'startup-select'))) { writeFileSync(join(ctx.cwd, 'startup-session-file'), ctx.sessionManager.getSessionFile()); const choice = await ctx.ui.select('Startup selection', ['yes', 'no']); pi.appendEntry('startup-answer', { choice }); } }); }`
    );
    const sdk = await import("@earendil-works/pi-coding-agent");
    const agentDir = join(appDir, "pi");
    const manager = new sdk.DefaultPackageManager({
      cwd: workspace,
      agentDir,
      settingsManager: sdk.SettingsManager.create(workspace, agentDir),
    });
    await manager.installAndPersist(fixture);
    if (process.argv.includes("--ecosystem")) {
      const installed = JSON.parse(
        readFileSync(join(desktop, "output/pi-ecosystem/installation.json"), "utf8")
      );
      for (const item of installed.packages) await manager.installAndPersist(item.installedPath);
    }
    const application = await import(pathToFileURL(join(output, "application.cjs")).href);
    host = application.host;
    database = application.database;
    await application.usage.init();
    db = database.openDatabase("application-check", "normal");
    checks.realApplicationDatabaseOpened = !!db
      .prepare("SELECT name FROM sqlite_master WHERE name='chat_session'")
      .get();
    host.init();
    window = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    await window.loadURL("data:text/html,<html><body>Runtime verification</body></html>");
    await window.webContents.executeJavaScript(`(() => {
      const { ipcRenderer } = require('electron'); const fs = require('node:fs');
      globalThis.runtimeEvents = []; globalThis.interactions = []; globalThis.terminalFrames = []; globalThis.runtimeFaults = []; globalThis.pendingTools = new Map(); globalThis.nativeContexts = new Map(); globalThis.nativeUiBehavior = 'answer';
      globalThis.nativeUiWaiting = new Promise(resolve => { globalThis.nativeUiEntered = resolve; });
      ipcRenderer.on('pi-session-context', (_event, value) => nativeContexts.set(value.sessionId, value));
      ipcRenderer.on('pi-session-ui', (_event, value) => { if (value.phase === 'prompt-start' && value.event.kind === 'select') { nativeUiEntered(value.sessionId); if (nativeUiBehavior === 'answer') void ipcRenderer.invoke('pi-session:terminal-input', { sessionId: value.sessionId, data: String.fromCharCode(13) }); } });
      globalThis.waitingTool = new Promise(resolve => { globalThis.enteredWait = resolve; });
      ipcRenderer.on('pi-session-event', (_event, value) => runtimeEvents.push(value));
      ipcRenderer.on('pi-session-terminal', (_event, value) => terminalFrames.push(value));
      ipcRenderer.on('pi-session-runtime-error', (_event, value) => runtimeFaults.push(value));
      ipcRenderer.on('pi-session-interactions', (_event, value) => {
        interactions.push(value);
        for (const approval of value.approvals) void ipcRenderer.invoke('pi-session:approve-tool', { sessionId: value.sessionId, requestId: approval.requestId, choice: JSON.parse(approval.input).value === 'deny' ? 'deny' : 'allow' });
        for (const question of value.questions) void ipcRenderer.invoke('pi-session:answer-question', { sessionId: value.sessionId, requestId: question.requestId, answers: [{ questionId: 'choice', selectedValues: ['yes'], otherText: '' }] });
      });
      ipcRenderer.on('pi-tool-cancel', (_event, value) => pendingTools.delete(value.executionId));
      ipcRenderer.on('pi-tool-call', (_event, value) => {
        if (value.args.value === 'wait') { pendingTools.set(value.executionId, value); enteredWait(value.executionId); return; }
        fs.writeFileSync(${JSON.stringify(join(workspace, "app-written.txt"))}, value.args.value);
        void ipcRenderer.invoke('pi-session:tool-update', { ...value, partial: { content: 'writing' } });
        void ipcRenderer.invoke('pi-session:tool-result', { ...value, result: { content: 'written:' + value.args.value, metadata: { value: value.args.value } } });
      });
    })()`);
    const customTools = [
      {
        name: "app_write",
        description: "Write the verification artifact",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
        },
        risk: "write",
        source: "application-check",
        executionIdentity: "fixture-v1",
      },
    ];
    const id = randomUUID();
    const piId = randomUUID();
    const create = async sessionId => {
      const result = await invoke("pi-session:create", {
        sessionId,
        piSessionId: piId,
        databaseName: "application-check",
        scope: "application-check",
        cwd: workspace,
        modelRef,
        systemPrompt: "HOST_BASE",
        interactive: true,
        customTools,
        retryMaxRetries: 0,
      });
      required(result.ok, result.error ?? "Application session was not created");
      live.add(sessionId);
      return result;
    };
    const created = await create(id);
    checks.createdThroughRealElectronIpc = created.piSessionId === piId;
    const file = join(appDir, "sessions/application-check", created.sessionFile);
    const prompt = async (text, extra = {}) => {
      const result = await invoke("pi-session:prompt", { sessionId: id, text, ...extra });
      required(result.ok, result.error ?? "Prompt failed");
      return result;
    };
    await prompt("DISPLAY-SAME", {
      display: { clientId: "first-display", content: [{ type: "text", text: "First original" }] },
    });
    await prompt("DISPLAY-SAME", {
      display: { clientId: "second-display", content: [{ type: "text", text: "Second original" }] },
    });
    const transcript = await invoke("pi-session:transcript", {
      sessionFile: created.sessionFile,
      databaseName: "application-check",
    });
    checks.duplicateTransformedInputDisplay =
      transcript.messages.some(
        message =>
          message.clientId === "first-display" &&
          JSON.stringify(message.content).includes("First original")
      ) &&
      transcript.messages.some(
        message =>
          message.clientId === "second-display" &&
          JSON.stringify(message.content).includes("Second original")
      );
    checks.nativeJsonlPersisted =
      existsSync(file) &&
      entries(file)
        .filter(entry => entry.type === "message" && entry.message.role === "user")
        .every(entry => typeof entry.message.inputId === "string");
    await prompt("app-write saved");
    checks.rendererToolWritesArtifact =
      readFileSync(join(workspace, "app-written.txt"), "utf8") === "saved";
    await prompt("app-write deny");
    checks.existingApprovalRejectsBeforeWrite =
      readFileSync(join(workspace, "app-written.txt"), "utf8") === "saved";
    await prompt("host-question");
    checks.productQuestionRoundTrip = entries(file).some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "ask-question" &&
        !entry.message.isError &&
        JSON.stringify(entry.message.content).includes("yes")
    );
    const canceled = invoke("pi-session:prompt", { sessionId: id, text: "app-write wait" });
    await window.webContents.executeJavaScript("globalThis.waitingTool");
    const steered = await invoke("pi-session:steer", { sessionId: id, text: "queued-before-stop" });
    required(steered.ok, steered.error ?? "Steer was not accepted");
    const stopped = await invoke("pi-session:abort", { sessionId: id });
    report.stoppedInputs = stopped;
    await canceled;
    checks.stopReturnsUndeliveredInput =
      stopped.ok &&
      stopped.stranded.includes("queued-before-stop") &&
      stopped.strandedInputs.some(
        input => input.text === "queued-before-stop" && typeof input.inputId === "string"
      );
    checks.stoppedToolDoesNotWrite =
      (await window.webContents.executeJavaScript("pendingTools.size === 0")) &&
      readFileSync(join(workspace, "app-written.txt"), "utf8") === "saved";
    await prompt("needs-retry", {
      display: { clientId: "retry-client", content: [{ type: "text", text: "needs-retry" }] },
    });
    const retryUser = entries(file).findLast(
      entry => entry.type === "message" && entry.message.role === "user"
    );
    await prompt("needs-retry", { retry: { entryId: retryUser.id } });
    checks.retryKeepsOriginalUserEntry =
      entries(file).filter(
        entry =>
          entry.type === "message" &&
          entry.message.role === "user" &&
          entry.message.inputId === retryUser.message.inputId
      ).length === 1;
    const firstUser = entries(file).find(
      entry => entry.type === "message" && entry.message.role === "user"
    );
    const edited = await invoke("pi-session:edit", {
      location: { sessionFile: created.sessionFile, databaseName: "application-check" },
      edit: { kind: "omit", entryIds: [firstUser.id] },
    });
    required(edited.ok, edited.error ?? "History edit failed");
    checks.liveHistoryEditedByOwningContainer = !edited.messages.some(message =>
      message.piEntryIds?.includes(firstUser.id)
    );
    await prompt("managed-child");
    checks.managedSubagentUsesRemoteSession = entries(file).some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "spawn_agent" &&
        !entry.message.isError
    );
    if (process.argv.includes("--ecosystem")) {
      await prompt("ecosystem-fetch");
      checks.publishedExtensionRunsViaProductHost = entries(file).some(
        entry =>
          entry.type === "message" &&
          entry.message.role === "toolResult" &&
          entry.message.toolName === "fetch_content" &&
          !entry.message.isError &&
          JSON.stringify(entry.message.content).includes("Example Domain")
      );
    }
    checks.hostPromptPrecedesNativeHooks =
      requests.length > 0 && requests.every(request => request.nativeHook);
    const disposed = await invoke("pi-session:dispose", { sessionId: id });
    required(disposed.ok, "Session disposal failed");
    live.delete(id);
    const reopenedId = randomUUID();
    const reopened = await invoke("pi-session:create", {
      sessionId: reopenedId,
      piSessionId: piId,
      databaseName: "application-check",
      sessionFile: created.sessionFile,
      scope: "application-check",
      cwd: workspace,
      modelRef,
      systemPrompt: "HOST_BASE",
      interactive: true,
      customTools,
      retryMaxRetries: 0,
    });
    required(reopened.ok, reopened.error ?? "Session reopen failed");
    live.add(reopenedId);
    checks.reopenPreservesIdentityAndHistory =
      reopened.piSessionId === piId &&
      reopened.sessionFile === created.sessionFile &&
      (
        await invoke("pi-session:transcript", {
          sessionFile: created.sessionFile,
          databaseName: "application-check",
        })
      ).messages.length > 0;
    const lock = await invoke("pi-session:lock-library", { databaseName: "application-check" });
    required(lock.ok, lock.error ?? "Library lock failed");
    live.delete(reopenedId);
    const blocked = await invoke("pi-session:create", {
      sessionId: randomUUID(),
      piSessionId: randomUUID(),
      databaseName: "application-check",
      scope: "blocked",
      cwd: workspace,
      modelRef,
      systemPrompt: "HOST_BASE",
    });
    checks.librarySyncExcludesNewWriter = !blocked.ok;
    await invoke("pi-session:unlock-library", { databaseName: "application-check" });
    const usage = await invoke("model-usage:list", { limit: 1000 });
    checks.actualUsageDatabaseRecordedCalls =
      usage.total > 0 && usage.items.some(item => item.sessionId === piId);
    checks.nativeTerminalFramesReachCreatingWindow = await window.webContents.executeJavaScript(
      "terminalFrames.length > 0"
    );
    const faults = await window.webContents.executeJavaScript("runtimeFaults");
    checks.noRuntimeFaults = faults.length === 0;
    const startupWorkspace = join(profile, "startup-workspace");
    mkdirSync(startupWorkspace, { recursive: true });
    writeFileSync(join(startupWorkspace, "startup-select"), "");
    const startupId = randomUUID();
    stage("native-startup-selection");
    const startupCreated = await invoke("pi-session:create", {
      sessionId: startupId,
      piSessionId: randomUUID(),
      databaseName: "application-check",
      scope: "startup-select",
      cwd: startupWorkspace,
      modelRef,
      systemPrompt: "HOST_BASE",
      interactive: true,
      customTools,
      retryMaxRetries: 0,
    });
    required(startupCreated.ok, startupCreated.error ?? "Native startup dialog was not completed");
    live.add(startupId);
    await invoke("pi-session:terminal-resize", { sessionId: startupId, columns: 90, rows: 30 });
    required(
      (await invoke("pi-session:prompt", { sessionId: startupId, text: "startup finished" })).ok,
      "Startup session did not run"
    );
    const startupFile = join(appDir, "sessions/application-check", startupCreated.sessionFile);
    checks.startupNativeUiCanUseTerminalBeforeCreateReturns = entries(startupFile).some(
      entry =>
        entry.type === "custom" &&
        entry.customType === "startup-answer" &&
        entry.data.choice === "yes"
    );
    await invoke("pi-session:dispose", { sessionId: startupId });
    live.delete(startupId);
    stage("close-during-native-startup");
    await window.webContents.executeJavaScript(
      "nativeUiBehavior = 'wait'; nativeUiWaiting = new Promise(resolve => { nativeUiEntered = resolve; }); void 0;"
    );
    const canceledStartupId = randomUUID();
    const canceledPiId = randomUUID();
    const canceledStartup = invoke("pi-session:create", {
      sessionId: canceledStartupId,
      piSessionId: canceledPiId,
      databaseName: "application-check",
      scope: "close-during-startup",
      cwd: startupWorkspace,
      modelRef,
      systemPrompt: "HOST_BASE",
      interactive: true,
      customTools,
      retryMaxRetries: 0,
    }).then(
      value => ({ value }),
      error => ({ error: error.message })
    );
    await bounded(
      Promise.race([
        window.webContents.executeJavaScript("nativeUiWaiting"),
        canceledStartup.then(result => {
          throw new Error(
            "Startup ended before opening its native selector: " + JSON.stringify(result)
          );
        }),
      ]),
      "native startup selector"
    );
    // 启动选择框早于 ready，上下文通知只在 ready 后发布。
    const unfinishedFile = readFileSync(join(startupWorkspace, "startup-session-file"), "utf8");
    required(unfinishedFile.includes(canceledPiId), "Startup marker belongs to another session");
    window.destroy();
    window = undefined;
    stage("dispose-canceled-native-startup");
    await bounded(host.dispose(canceledStartupId), "window-close startup disposal");
    required(
      typeof (await bounded(canceledStartup, "closed renderer invocation")).error === "string",
      "A destroyed renderer retained its invocation"
    );
    stage("reopen-canceled-native-startup");
    window = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    await window.loadURL("data:text/html,<html><body>Reopen canceled startup</body></html>");
    const reused = await invoke("pi-session:create", {
      sessionId: canceledStartupId,
      piSessionId: canceledPiId,
      sessionFile: unfinishedFile.split(/[\\/]/).at(-1),
      databaseName: "application-check",
      scope: "reused-startup",
      cwd: workspace,
      modelRef,
      systemPrompt: "HOST_BASE",
      retryMaxRetries: 0,
    });
    required(reused.ok, reused.error ?? "Canceled startup retained its owner or file lease");
    live.add(canceledStartupId);
    checks.closingCreatingWindowReleasesOwnerAndFileLease = reused.piSessionId === canceledPiId;
    stage("renderer-installed-plugin-runtime");
    await verifyApplicationPlugin({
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
    });
    const finalUsage = await invoke("model-usage:list", { limit: 1000 });
    report = {
      ...report,
      pluginRendererIntegration: true,
      moduleReadinessFixture: true,
      checks,
      modelRequests: requests.length,
      sessionFile: file,
      usageCalls: finalUsage.total,
      runtimeFaults: faults,
    };
    required(
      Object.values(checks).every(value => value === true),
      "Application checks did not all pass"
    );
    report.status = "passed";
  } catch (error) {
    errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
    report = { ...report, status: "failed", checks };
    console.error(error);
  } finally {
    for (const id of live) {
      try {
        await host?.dispose(id);
      } catch (error) {
        errors.push(error.message);
      }
    }
    window?.destroy();
    db?.close();
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    report = { ...report, finishedAt: new Date().toISOString(), errors };
    save();
    console.log(JSON.stringify(report, null, 2));
  }
  return report.status === "passed" && errors.length === 0 ? 0 : 1;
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
