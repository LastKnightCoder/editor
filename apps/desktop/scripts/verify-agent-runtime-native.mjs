import {
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve, join, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { randomUUID } from "node:crypto";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(desktop, "output", "agent-runtime-native");
const temporaryRoot = resolve(tmpdir());
const root = mkdtempSync(join(temporaryRoot, "tau-pi-native-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
let runtime;
let host;
let terminal;
let report = { runId: randomUUID(), startedAt: new Date().toISOString(), status: "running" };
const failures = [];

async function verify() {
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await build({
    configFile: false,
    logLevel: "error",
    build: {
      emptyOutDir: false,
      outDir: output,
      lib: {
        entry: join(desktop, "src-electron/main/modules/agent-runtime/native.ts"),
        formats: ["es"],
        fileName: () => "native.mjs",
      },
      rollupOptions: { external: ["@earendil-works/pi-coding-agent", /^node:/] },
    },
  });
  const { AgentRuntimeTerminal, NativePiRuntime } = await import(
    pathToFileURL(join(output, "native.mjs")).href
  );
  const sdk = await import("@earendil-works/pi-coding-agent");
  const ai = await import("@earendil-works/pi-ai");
  const sdkRoot = realpathSync(join(desktop, "node_modules/@earendil-works/pi-coding-agent"));
  const fixture = join(root, "fixture");
  const extensionDirectory = join(fixture, "extensions");
  mkdirSync(extensionDirectory, { recursive: true });
  const originals = [
    "hello.ts",
    "dynamic-tools.ts",
    "protected-paths.ts",
    "input-transform.ts",
    "questionnaire.ts",
    "custom-footer.ts",
  ];
  for (const name of originals)
    copyFileSync(join(sdkRoot, "examples/extensions", name), join(extensionDirectory, name));
  writeFileSync(
    join(fixture, "package.json"),
    JSON.stringify({
      name: "@tau/native-pi-compat-fixture",
      version: "1.0.0",
      pi: { extensions: ["extensions"] },
    })
  );
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  if (!agentDir) throw new Error("独立 Pi 目录未初始化");
  const settings = sdk.SettingsManager.create(root, agentDir);
  settings.applyOverrides({ quietStartup: true, theme: "dark", tuiMode: "regular" });
  const packages = new sdk.DefaultPackageManager({
    cwd: root,
    agentDir,
    settingsManager: settings,
  });
  await packages.installAndPersist(fixture);
  const configured = packages.listConfiguredPackages();
  if (
    !configured.some(item => item.installedPath && resolve(item.installedPath) === resolve(fixture))
  )
    throw new Error("原生包没有经过安装登记：" + JSON.stringify(configured));
  console.log("[native-pi] package installed through native package manager");

  const faux = ai.fauxProvider({});
  const response = (name, args) => [
    ai.fauxAssistantMessage([ai.fauxToolCall(name, args)], { stopReason: "toolUse" }),
    ai.fauxAssistantMessage([ai.fauxText("completed")]),
  ];
  faux.setResponses([
    ...response("questionnaire", {
      questions: [
        {
          id: "choice",
          prompt: "Choose the workflow",
          allowOther: false,
          options: [
            { value: "native", label: "Native" },
            { value: "other", label: "Other" },
          ],
        },
      ],
    }),
    ...response("hello", { name: "Tau" }),
    ...response("echo_late", { message: "dynamic" }),
    ...response("nested_probe", {}),
    ...response("read", { path: "unused" }),
    ...response("write", { path: join(root, ".env"), content: "blocked by installed extension" }),
  ]);
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    allowModelNetwork: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  await modelRuntime.setRuntimeApiKey(faux.provider.id, "faux-test-key");
  const model = modelRuntime.getModel(faux.provider.id, faux.getModel().id);
  if (!model) throw new Error("测试模型未注册");

  const checks = {};
  let customPrompts = 0;
  let terminalBytes = 0;
  let terminalFrames = 0;
  terminal = new AgentRuntimeTerminal({
    columns: 100,
    rows: 36,
    send(frame) {
      terminalFrames++;
      if (frame.output.type === "data") terminalBytes += Buffer.byteLength(frame.output.data);
    },
  });
  const probes = pi => {
    pi.on("ui_prompt_start", event => {
      if (event.kind !== "custom") return;
      customPrompts++;
      setImmediate(() => {
        if (!terminal?.acceptInput("\r")) throw new Error("原生交互没有接收输入");
      });
    });
    pi.registerCommand("native-state", {
      handler: async (_args, context) => {
        pi.appendEntry("native-state", { value: 7 });
        checks.synchronousAppend = context.sessionManager
          .getBranch()
          .some(
            entry =>
              entry.type === "custom" &&
              entry.customType === "native-state" &&
              entry.data?.value === 7
          );
        const active = pi.getActiveTools();
        pi.setActiveTools(active.filter(name => name !== "hello"));
        checks.synchronousTools = !pi.getActiveTools().includes("hello");
        pi.setActiveTools(active);
      },
    });
    pi.registerTool({
      name: "nested_probe",
      label: "Nested",
      description: "Native nested execution",
      parameters: { type: "object", properties: {} },
      async execute(_id, _args, _signal, _update, context) {
        const result = await context.executeTool("hello", { name: "Nested" });
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          details: { nested: true },
        };
      },
    });
    pi.registerTool({
      name: "read",
      label: "Read override",
      description: "Native override",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      async execute() {
        return { content: [{ type: "text", text: "overridden" }], details: { override: true } };
      },
    });
  };
  const events = [];
  const readySessions = [];
  const activeFiles = new Set();
  console.log("[native-pi] initializing native TUI");
  host = await NativePiRuntime.create({
    cwd: root,
    agentDir,
    modelRuntime,
    model,
    settingsManager: settings,
    sessionManager: sdk.SessionManager.create(root, join(root, "sessions")),
    resourceLoaderOptions: { extensionFactories: [probes] },
    terminal,
    presentation: { initialThemeSetting: "dark", tuiMode: "regular" },
    onEvent: message => {
      events.push(message);
    },
    onSessionReady: value => {
      readySessions.push(value.session.sessionId);
    },
    async prepareSession(target) {
      const file = target.sessionManager.getSessionFile();
      if (!file) return;
      if (activeFiles.has(file)) throw new Error("会话文件存在两个写入者");
      activeFiles.add(file);
      return {
        dispose() {
          activeFiles.delete(file);
        },
      };
    },
  });
  runtime = host.runtime;
  console.log("[native-pi] native TUI ready");
  checks.nativeModeInitialized = true;
  checks.installedPackageLoaded = originals.every(name =>
    runtime.services.resourceLoader
      .getExtensions()
      .extensions.some(
        extension =>
          extension.resolvedPath &&
          resolve(extension.resolvedPath) === resolve(extensionDirectory, name)
      )
  );
  checks.startupDynamicTool = runtime.session.getActiveToolNames().includes("echo_session");
  await runtime.session.prompt("/native-state");
  await runtime.session.prompt("?quick Ask the questionnaire");
  await runtime.session.prompt("Call hello");
  await runtime.session.prompt("/add-echo-tool echo_late");
  checks.commandDynamicTool = runtime.session.getActiveToolNames().includes("echo_late");
  await runtime.session.prompt("Call echo_late");
  await runtime.session.prompt("Call nested_probe");
  await runtime.session.prompt("Call overridden read");
  await runtime.session.prompt("Attempt the protected write");
  const results = runtime.session.messages.filter(message => message.role === "toolResult");
  const questionnaire = results.find(message => message.toolName === "questionnaire");
  checks.nativeQuestionnaireAnswered =
    questionnaire?.details?.answers?.[0]?.value === "native" &&
    questionnaire?.details?.cancelled === false;
  checks.nativeCustomPrompt = customPrompts > 0;
  checks.dynamicToolExecuted = results.some(
    message => message.toolName === "echo_late" && !message.isError
  );
  checks.nestedExecuted = results.some(
    message => message.toolName === "nested_probe" && !message.isError
  );
  checks.overrideExecuted = results.some(
    message => message.toolName === "read" && message.details?.override === true
  );
  checks.installedGuardExecuted =
    !existsSync(join(root, ".env")) &&
    results.some(message => message.toolName === "write" && message.isError);
  const firstUser = runtime.session.messages.find(message => message.role === "user");
  checks.nativeInputTransform =
    firstUser?.content?.some(
      block => block.type === "text" && block.text.startsWith("Respond briefly")
    ) === true;
  const history = sdk.SessionManager.open(runtime.session.sessionFile).getBranch();
  checks.persistedState = history.some(
    entry =>
      entry.type === "custom" && entry.customType === "native-state" && entry.data?.value === 7
  );
  const originalId = runtime.session.sessionId;
  const originalFile = runtime.session.sessionFile;
  const anchor = history.find(entry => entry.type === "message" && entry.message.role === "user");
  if (!anchor || !originalFile) throw new Error("原会话缺少可分叉的持久用户 entry");
  const fork = await runtime.fork(anchor.id, { position: "at" });
  checks.nativeForkRestoresBranch =
    !fork.cancelled &&
    runtime.session.sessionId !== originalId &&
    runtime.session.sessionManager
      .getBranch()
      .some(entry => entry.type === "custom" && entry.customType === "native-state");
  checks.originalHistoryPreserved = sdk.SessionManager.open(originalFile)
    .getBranch()
    .some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "questionnaire"
    );
  const forkId = runtime.session.sessionId;
  const fresh = await runtime.newSession();
  checks.nativeNewSessionRebinds =
    !fresh.cancelled &&
    runtime.session.sessionId !== forkId &&
    runtime.session.getActiveToolNames().includes("echo_session");
  checks.sessionObserverRebound =
    readySessions[0] === originalId &&
    readySessions.at(-1) === runtime.session.sessionId &&
    readySessions.includes(forkId);
  checks.singleActiveFileLease =
    activeFiles.size === 1 && activeFiles.has(runtime.session.sessionFile);
  await host.flush();
  checks.terminalOutputDelivered = terminalFrames > 0 && terminalBytes > 0;
  checks.projectNativeRuntimeEvents = events.some(
    message => message.event.type === "agent_settled" && message.sessionId === originalId
  );
  report = {
    ...report,
    model: "official faux provider; no external LLM request",
    runtime:
      "project NativePiRuntime + real AgentSessionRuntime / InteractiveMode / AgentRuntimeTerminal",
    installation: "real DefaultPackageManager.installAndPersist(local original-example package)",
    originals,
    checks,
    terminalFrames,
    terminalBytes,
    applicationIntegrationComplete: false,
  };
  if (Object.values(checks).some(value => value !== true))
    throw new Error("原生兼容检查未全部通过");
}

let exitCode = 0;
try {
  await verify();
} catch (error) {
  exitCode = 1;
  failures.push(error instanceof Error ? error.message : String(error));
  console.error(error);
} finally {
  try {
    if (host) await host.dispose();
    else await terminal?.dispose();
  } catch (error) {
    exitCode = 1;
    failures.push(error instanceof Error ? error.message : String(error));
    console.error(error);
  }
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (dirname(resolve(root)) !== temporaryRoot || !basename(root).startsWith("tau-pi-native-")) {
    exitCode = 1;
    failures.push("Unexpected cleanup path");
  } else rmSync(root, { recursive: true, force: true });
}
report = {
  ...report,
  status: exitCode === 0 ? "passed" : "failed",
  finishedAt: new Date().toISOString(),
  failures,
};
writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
process.exit(exitCode);
