import { piExtensionPackage } from "./pi-extension-package.mjs";
import assert from "node:assert/strict";
import { app, utilityProcess } from "electron";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const desktop = resolve(import.meta.dirname, "..");
const billionContext = process.argv.includes("--billion-context");
const root = join(
  desktop,
  billionContext ? "output/pi-billion-context" : "output/pi-ecosystem-expanded"
);
const previousFile = process.argv.find(arg => arg.startsWith("--reuse="))?.slice(8);
const previous = previousFile ? JSON.parse(readFileSync(resolve(previousFile), "utf8")) : undefined;
const profile = previous?.profile ?? mkdtempSync(join(tmpdir(), "tau-pi-ecosystem-"));
const settings = JSON.parse(readFileSync(join(homedir(), ".editor/setting.json"), "utf8"));
const provider = settings.llmProviders?.find(
  p => p.apiKey?.trim() && p.models?.some(m => m.id === "deepseek-flash")
);
assert(provider, "Configured Deepseek Flash is required");
const model = provider.models.find(m => m.id === "deepseek-flash");
const secrets = settings.llmProviders.map(p => p.apiKey).filter(Boolean);
const redact = value =>
  secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), String(value));
const runId = randomUUID();
const output = join(root, runId);
mkdirSync(output, { recursive: true });
app.setPath("userData", join(profile, "electron"));
app.setAppLogsPath(join(profile, "logs"));
app.on("window-all-closed", () => undefined);
const report = {
  runId,
  output,
  profile,
  startedAt: new Date().toISOString(),
  status: "running",
  piVersion: "1.5.2",
  environment: {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    electron: process.versions.electron,
  },
  model: model.id,
  externalModelConfigured: true,
  externalModel: false,
  fullApplicationIntegration: false,
  moduleReadinessFixture: false,
  installer: "real Tau Pi adapter backend and utilityProcess",
  packages: [],
  scenarios: [],
  sessions: [],
  errors: [],
};
const save = () => {
  const text = redact(JSON.stringify(report, null, 2));
  writeFileSync(join(output, "report.json"), text);
  writeFileSync(join(root, "latest.json"), text);
};
const stage = value => {
  report.stage = value;
  save();
  console.info("[pi-ecosystem]", value);
};
const candidates = billionContext
  ? [["billion-context", "0.1.218"]]
  : [
      ["@narumitw/pi-plan-mode", "0.63.3"],
      ["@juicesharp/rpiv-todo", "2.16.0"],
      ["@juicesharp/rpiv-ask-user-question", "2.16.0"],
      ["@juicesharp/rpiv-i18n", "2.16.0"],
      ["@heyhuynhgiabuu/pi-pretty", "0.10.3"],
      ["pi-mcp-extension", "1.16.8"],
      ["cc-safety-net", "2.9.0"],
      ["pi-memory", "0.4.2"],
      ["pi-simplify", "0.2.3"],
    ];
const cleanup = [];
const limit = setTimeout(() => {
  report.status = "failed";
  report.errors.push("Overall verification deadline exceeded");
  save();
  app.exit(1);
}, 1800000);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function poll(read, label, timeout = 240000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await pause(100);
  }
  throw new Error("Timed out: " + label);
}
async function verify() {
  try {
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
    const pluginId = "tau.pi-extensions";
    const pluginRoot = join(profile, "plugins");
    const directory = join(pluginRoot, pluginId);
    const updates = new PluginUpdates(pluginRoot, piExtensionPackage.minimumHostVersion);
    if (!existsSync(join(directory, "manifest.json"))) {
      await updates.stageZip(piExtensionPackage.archive);
      await updates.apply(pluginId, async () => true);
    }
    const artifact = await readPluginPackage(directory, piExtensionPackage.minimumHostVersion);
    const artifacts = new AgentArtifactStore(join(profile, "artifacts"));
    const catalog = new AgentRuntimeModuleCatalog(artifacts);
    cleanup.push(
      () => artifacts.dispose(),
      () => catalog.dispose()
    );
    const registration = await catalog.registerPackage({ directory, manifest: artifact.manifest });
    cleanup.push(() => registration.dispose());
    const runtimeModule = registration.modules[0];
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
          env: {
            ...backendEnvironment(),
            HOME: profile,
            USERPROFILE: profile,
            TAU_PI_EXTENSION_CACHE: join(profile, "cache"),
          },
          stdio: "pipe",
          serviceName: "Tau real ecosystem installer",
        });
        for (const channel of ["stdout", "stderr"])
          child[channel]?.on("data", data =>
            appendFileSync(join(output, "installer.log"), redact(data.toString()))
          );
        return child;
      },
    });
    cleanup.push(() => backends.dispose());
    const installed = new Map();
    for (const [name, version] of candidates) {
      stage("install " + name + "@" + version);
      const result = {
        name,
        version,
        source: `npm:${name}@${version}`,
        installed: false,
        loaded: false,
        functional: false,
      };
      report.packages.push(result);
      try {
        const reused = previous?.packages.find(p => p.name === name && p.installed);
        let reference = reused?.reference;
        if (!reference) {
          const operationId = randomUUID();
          await backends.call(descriptor, "install", {
            operationId,
            selectionId: operationId,
            workspaceId: "ecosystem-verification",
            spec: result.source,
          });
          const status = await poll(
            async () => {
              const status = await backends.call(descriptor, "status", { operationId });
              return status.state === "running" ? undefined : status;
            },
            name,
            300000
          );
          assert.equal(status.state, "completed", JSON.stringify(status));
          reference = status.package;
        }
        const snapshot = await backends.call(descriptor, "inspect", reference);
        Object.assign(result, {
          installed: true,
          installation: reused ? "reused-verified-cache" : "installed-via-backend",
          ...(reused ? { reusedFromRunId: previous.runId } : {}),
          reference,
          resourceCounts: reference.summary.counts,
          snapshotRevision: reference.revision,
        });
        installed.set(name, { reference, snapshot, result });
      } catch (error) {
        result.installError = redact(error.message);
      }
      save();
    }
    const access = new PiSessionAccess();
    let sessionIndex = 0;
    const start = async (names, options = {}) => {
      const label =
        String(++sessionIndex).padStart(2, "0") +
        "-" +
        (options.label ?? names.join("+")).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 90);
      const cwd = options.cwd ?? join(profile, "workspaces", runId, label);
      const agentDir = options.agentDir ?? join(profile, "agents", runId, label);
      mkdirSync(cwd, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      if (options.setup) await options.setup({ cwd, agentDir });
      const leases = names.map(name => {
        const { reference } = installed.get(name);
        return {
          ...catalog.acquire(runtimeModule),
          bundle: {
            providerId: "packages",
            extensionId: reference.installationId,
            revision: reference.revision,
            configurationRevision: reference.revision,
            runtimeModule,
            source: reference,
            contracts: [{ id: "tau.engine.pi", major: 1, minMinor: 0 }],
            resources: [],
          },
        };
      });
      const faults = [],
        events = [],
        ui = [],
        frames = [];
      const id = randomUUID();
      let session;
      try {
        session = await RemotePiSession.create({
          id,
          workspaceId: label,
          cwd,
          agentDir,
          access,
          tools: [],
          authorize: async () => undefined,
          systemPrompt: () =>
            "You are verifying third-party Pi extension compatibility in an isolated temporary workspace. Follow the user's requested tool calls exactly. Never inspect credentials or files outside this workspace. Keep responses short. Do not call network or process tools unless explicitly requested.",
          resolveWorkspace: (_target, previous) => previous,
          onError: error => faults.push({ code: error.code, message: redact(error.message) }),
          onEvent: event => {
            events.push(event);
            if (
              event.type === "message_end" &&
              event.message?.role === "assistant" &&
              event.message.usage?.output > 0
            )
              report.externalModel = true;
          },
          onUiPrompt: (phase, event) => ui.push({ phase, event }),
          onTerminal: frame => {
            if (frame.output?.type === "data") frames.push(frame.output.data);
          },
          process: () =>
            spawnElectronAgentRuntime(join(bundles, "worker.mjs"), {
              cwd,
              name: "Tau Pi ecosystem " + label,
              env: {
                ...process.env,
                HOME: profile,
                USERPROFILE: profile,
                XDG_CONFIG_HOME: join(profile, ".config"),
                ...(billionContext
                  ? {
                      XDG_DATA_HOME: join(profile, "bili", runId, options.biliKey ?? label, "data"),
                      XDG_STATE_HOME: join(
                        profile,
                        "bili",
                        runId,
                        options.biliKey ?? label,
                        "state"
                      ),
                      XDG_CACHE_HOME: join(
                        profile,
                        "bili",
                        runId,
                        options.biliKey ?? label,
                        "cache"
                      ),
                      ACP_AUTO_UPDATE: "0",
                    }
                  : {}),
                APPDATA: join(profile, "AppData/Roaming"),
                LOCALAPPDATA: join(profile, "AppData/Local"),
                PI_MEMORY_DIR: join(profile, "memory", runId, options.memoryKey ?? label),
                PI_MEMORY_EXIT_SUMMARY: "0",
                PI_MEMORY_QMD_UPDATE: "off",
                ...options.env,
              },
              onOutput: (channel, data) =>
                appendFileSync(join(output, label + ".runtime.log"), redact(data)),
            }),
          onAllocated: value => {
            session = value;
          },
          initialization: {
            providers: [{ ...provider, models: [{ ...model, maxTokens: 1600 }] }],
            modelRef: { providerId: provider.id, modelId: model.id },
            authPath: join(agentDir, "auth.json"),
            modelsPath: join(agentDir, "models.json"),
            sessionDir: join(cwd, "sessions"),
            ...(options.sessionFile
              ? { sessionFile: options.sessionFile }
              : { piSessionId: randomUUID() }),
            initialMessages: [],
            modules: leases.map(lease => ({
              entry: lease.entry,
              engines: lease.engines,
              bundle: lease.bundle,
            })),
          },
        });
        const record = {
          label,
          sessionId: session.sessionId,
          packages: names,
          cwd,
          agentDir,
          closed: false,
        };
        report.sessions.push(record);
        let closing;
        const close = () =>
          (closing ??= (async () => {
            const sessionFile = session.sessionFile;
            try {
              await session?.dispose();
            } finally {
              if (session?.hasExited) for (const lease of leases) lease.dispose();
              if (sessionFile && existsSync(sessionFile))
                writeFileSync(
                  join(output, label + ".session.jsonl"),
                  redact(readFileSync(sessionFile, "utf8"))
                );
              writeFileSync(
                join(output, label + ".events.json"),
                redact(
                  JSON.stringify({ faults, ui, terminalBytes: frames.join("").length }, null, 2)
                )
              );
              Object.assign(record, {
                closed: session.hasExited,
                faults: faults.length,
                terminalBytes: frames.join("").length,
              });
              writeFileSync(join(output, label + ".terminal.txt"), redact(frames.join("")));
              if (billionContext) {
                const biliLog = join(
                  profile,
                  "bili",
                  runId,
                  options.biliKey ?? label,
                  "state",
                  "billion-context",
                  "bili.log"
                );
                if (existsSync(biliLog))
                  writeFileSync(
                    join(output, label + ".bili.log"),
                    redact(readFileSync(biliLog, "utf8"))
                  );
              }
              if (session.hasExited)
                for (const name of ["auth.json", "models.json"]) {
                  const file = join(agentDir, name);
                  if (existsSync(file)) unlinkSync(file);
                }
            }
          })());
        cleanup.push(close);
        return {
          session,
          cwd,
          agentDir,
          label,
          events,
          faults,
          ui,
          frames,
          close,
          entries: () => session.sessionManager.getEntries(),
          prompt: async text => {
            const signal = AbortSignal.timeout(120000);
            await session.prompt(text, { inputId: randomUUID(), signal });
            const assistants = session.sessionManager
              .getEntries()
              .filter(e => e.type === "message" && e.message?.role === "assistant");
            const last = assistants.at(-1)?.message;
            if (!text.startsWith("/"))
              assert(last && last.stopReason !== "error", last?.errorMessage ?? "No model answer");
            if (assistants.some(e => e.message.usage?.output > 0)) report.externalModel = true;
            return last;
          },
        };
      } catch (error) {
        await session?.dispose();
        for (const lease of leases) lease.dispose();
        throw error;
      }
    };
    for (const [name, value] of installed) {
      stage("probe " + name);
      try {
        const run = await start([name], { label: "probe-" + name });
        value.result.loaded = run.faults.length === 0;
        value.result.tools = run.session.getActiveToolNames();
        value.result.loadFaults = run.faults;
        value.result.sessionId = run.session.sessionId;
        await run.close();
      } catch (error) {
        value.result.loadError = redact(error.message);
      }
      save();
    }
    if (!process.argv.includes("--install-only")) {
      const { exercisePiEcosystem } = await import(
        billionContext
          ? "./pi-billion-context-scenarios.mjs"
          : "./pi-ecosystem-expanded-scenarios.mjs"
      );
      await exercisePiEcosystem({
        report,
        installed,
        start,
        output,
        profile,
        save,
        stage,
        model,
        provider,
      });
    }
    report.status =
      report.packages.every(p => p.installed && p.loaded) &&
      report.scenarios.every(s => s.status === "passed")
        ? "passed"
        : "completed-with-issues";
  } catch (error) {
    report.status = "failed";
    report.errors.push(redact(error.stack ?? error.message));
  } finally {
    for (const dispose of cleanup.reverse())
      try {
        await dispose();
      } catch (error) {
        report.errors.push(redact(error.message));
        report.status = "failed";
      }
    clearTimeout(limit);
    report.finishedAt = new Date().toISOString();
    const seen = new Set();
    const usage = {
      responses: 0,
      toolCalls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    };
    for (const session of report.sessions) {
      const file = join(output, session.label + ".session.jsonl");
      if (!existsSync(file)) continue;
      for (const line of readFileSync(file, "utf8").trim().split("\n").filter(Boolean)) {
        const entry = JSON.parse(line);
        const key = session.sessionId + ":" + entry.id;
        if (seen.has(key) || entry.message?.role !== "assistant") continue;
        seen.add(key);
        const message = entry.message;
        usage.toolCalls += message.content.filter(c => c.type === "toolCall").length;
        if (message.usage?.output > 0) {
          usage.responses++;
          for (const field of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"])
            usage[field] += message.usage[field] ?? 0;
        }
      }
    }
    report.modelUsage = usage;
    report.allSessionsExited = report.sessions.every(s => s.closed);
    if (!report.allSessionsExited) {
      report.status = "failed";
      report.errors.push("One or more verification containers did not confirm exit");
    }
    save();
    app.exit(report.status === "passed" ? 0 : 1);
  }
}
void app.whenReady().then(verify);
