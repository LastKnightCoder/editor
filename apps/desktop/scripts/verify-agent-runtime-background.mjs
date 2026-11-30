import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";

export async function verifyBackground(options = {}) {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const mode = options.mode ?? "node";
  const label = options.label ?? mode;
  const apiKey = options.apiKey ?? "fixture-not-secret-" + label;
  const output = join(desktop, "output/agent-runtime-background-" + mode);
  mkdirSync(output, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), "tau-pi-background-"));
  const cwd = join(profile, "workspace");
  const agentDir = options.agentDir ?? join(profile, "agent");
  const realmModule = join(profile, "model-realm.mjs");
  const realmWorker = `import { parentPort, workerData } from "node:worker_threads";
const sdk = await import(workerData.sdkUrl);
const models = await sdk.ModelRuntime.create({ authPath: workerData.authPath, modelsPath: workerData.modelsPath, allowModelNetwork: false });
const registrations = [];
await (await import(workerData.url)).default({ registerProvider(id, config) { registrations.push(id); models.registerProvider(id, config); } });
await models.refresh({ allowNetwork: false });
const model = models.getModel("background-fixture", "fixture");
const auth = model ? await models.getAuth(model) : undefined;
await models.settleCredentialWrites();
parentPort.postMessage({ pid: process.pid, registrations, modelAvailable: !!model, authAvailable: !!auth });`;
  writeFileSync(
    realmModule,
    `import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
export default { apiVersion: 1, configure(context) {
  const pi = context.native.use({ id: "tau.engine.pi", major: 1, minMinor: 0, is: value => !!value?.onSessionReady });
  context.register(pi.onSessionReady(async ({ session }) => {
    const url = pathToFileURL(process.env.TAU_AGENT_NATIVE_MODEL_EXTENSION_V1).href;
    const registrations = [];
    await (await import(url)).default({ registerProvider(id, config) { registrations.push(id); session.modelRuntime.registerProvider(id, config); } });
    if (registrations.length) throw new Error("Parent model registrations were unexpectedly replaced");
    let message;
    const result = await new Promise((resolve, reject) => {
      const sdkUrl = ${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))};
      const root = process.env.PI_CODING_AGENT_DIR;
      const worker = new Worker(new URL("data:text/javascript;base64," + Buffer.from(${JSON.stringify(realmWorker)}).toString("base64")), { workerData: { url, sdkUrl, authPath: join(root, "realm-auth-" + randomUUID() + ".json"), modelsPath: join(root, "realm-models-" + randomUUID() + ".json") } });
      worker.once("message", value => { message = value; });
      worker.once("error", reject);
      worker.once("exit", code => code === 0 && message ? resolve(message) : reject(new Error("Realm probe exited without evidence")));
    });
    if (result.pid !== process.pid || !result.registrations.includes("background-fixture") || !result.modelAvailable || !result.authAvailable) throw new Error("A separate realm sharing the PID did not restore the model configuration");
    session.sessionManager.appendCustomEntry("native-model-realm-proof", { parentUnchanged: true, samePid: true, separateRealmRegistered: true });
  }));
} };`
  );
  mkdirSync(cwd);
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(
    join(agentDir, "agents/verification-child.md"),
    "---\nname: verification-child\ndescription: Native background compatibility verification\nmodel: background-fixture/fixture\ntools: read\n---\nComplete the requested task with a short answer.\n"
  );
  const report = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    status: "running",
    profile,
    mode,
    fullApplicationIntegration: false,
    externalModel: false,
    checks: {},
    errors: [],
  };
  const save = () =>
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  const requests = [];
  let session;
  let server;
  let job;
  let finalStatus;
  const status = () => {
    if (!job) return undefined;
    const file = join(job.asyncDir, "status.json");
    const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
    if (current && current.runId !== job.runId)
      throw new Error("Background status belongs to another run");
    return current;
  };
  const terminal = value => value && !["queued", "running"].includes(value.state);
  async function waitForTerminal() {
    const read = status();
    if (terminal(read)) return read;
    return new Promise((resolve, reject) => {
      const check = () => {
        try {
          const current = status();
          if (terminal(current)) {
            clear();
            resolve(current);
          }
        } catch (error) {
          clear();
          reject(error);
        }
      };
      const observer = watch(job.asyncDir, check);
      const poll = setInterval(check, 250);
      const timeout = setTimeout(() => {
        clear();
        reject(new Error("Background runner observation timed out"));
      }, 60000);
      const clear = () => {
        observer.close();
        clearInterval(poll);
        clearTimeout(timeout);
      };
      check();
    });
  }
  try {
    save();
    if (!options.skipBuild) await buildAgentRuntimeVerification(desktop);
    const bundles = join(desktop, "output/agent-runtime-process");
    const { RemotePiSession } = await import(pathToFileURL(join(bundles, "session.mjs")).href);
    const { nodeAgentProcess } = await import(pathToFileURL(join(bundles, "node.mjs")).href);
    const { PiSessionAccess } = await import(pathToFileURL(join(bundles, "access.mjs")).href);
    server = createServer(async (request, response) => {
      try {
        let raw = "";
        for await (const part of request) raw += part;
        const body = JSON.parse(raw);
        const messages = body.messages.filter(
          message => !["system", "developer"].includes(message.role)
        );
        const user = [...messages].reverse().find(message => message.role === "user");
        const text =
          typeof user?.content === "string"
            ? user.content
            : (user?.content ?? [])
                .filter(part => part.type === "text")
                .map(part => part.text)
                .join(" ");
        const child = text.includes("Native background evidence");
        requests.push({
          child,
          model: body.model,
          owner: child ? text.includes("Native background evidence: " + label) : true,
          authMatches: request.headers.authorization === "Bearer " + apiKey,
        });
        let tool;
        if (messages.at(-1)?.role !== "tool" && !child) {
          if (text === "Stop the verification background run.")
            tool = { name: "subagent", args: { action: "stop", runId: job.runId } };
          else if (text === "Start the verification background run.")
            tool = {
              name: "subagent",
              args: {
                agent: "verification-child",
                task: "Native background evidence: " + label + "; give a short answer.",
                async: true,
                options: { context: "fresh", agentScope: "user" },
              },
            };
        }
        const answer = child
          ? "completed\n```acceptance-report\n" +
            JSON.stringify({
              criteriaSatisfied: [
                {
                  id: "criterion-1",
                  status: "satisfied",
                  evidence:
                    "Returned the requested short answer; no repository change was requested.",
                },
              ],
              changedFiles: [],
              testsAddedOrUpdated: [],
              commandsRun: [],
              validationOutput: [],
              residualRisks: ["none"],
              noStagedFiles: true,
              diffSummary: "No repository changes requested.",
              reviewFindings: [],
              manualNotes: "Completed the isolated native background response check.",
            }) +
            "\n```"
          : "completed";
        const base = {
          id: randomUUID(),
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
        };
        const send = value =>
          response.write("data: " + JSON.stringify({ ...base, ...value }) + "\n\n");
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        send({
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
                : { role: "assistant", content: answer },
              finish_reason: null,
            },
          ],
        });
        send({ choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] });
        send({
          choices: [],
          usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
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
    assert(address && typeof address !== "string");
    const installed = JSON.parse(
      readFileSync(join(desktop, "output/pi-ecosystem/installation.json"), "utf8")
    );
    const original = installed.packages.find(item => item.source === "npm:pi-subagents@0.90.0");
    assert(original);
    const manifest = JSON.parse(readFileSync(join(original.installedPath, "package.json"), "utf8"));
    const environment = {
      ...process.env,
      HOME: profile,
      USERPROFILE: profile,
      PI_SUBAGENTS_TEMP_ROOT: join(profile, "jobs"),
    };
    const createProcess =
      options.createProcess ??
      (() => {
        const child = fork(join(bundles, "worker.mjs"), [], {
          cwd,
          env: environment,
          stdio: ["ignore", "pipe", "pipe", "ipc"],
          serialization: "advanced",
          windowsHide: true,
        });
        child.stdout?.on("data", () => {});
        child.stderr?.on("data", data => {
          report.diagnostics = (report.diagnostics ?? "") + data;
        });
        return nodeAgentProcess(child);
      });
    await RemotePiSession.create({
      id: randomUUID(),
      workspaceId: "background-verification",
      cwd,
      agentDir,
      access: new PiSessionAccess(),
      process: () => createProcess({ cwd, environment, profile }),
      onAllocated: value => {
        session = value;
      },
      tools: [],
      authorize: async () => undefined,
      systemPrompt: () => "Execute the requested native subagent workflow.",
      resolveWorkspace: (_target, previous) => previous,
      initialization: {
        providers: [
          {
            id: "background-fixture",
            name: "Background fixture",
            api: "openai-completions",
            apiKey,
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [
              {
                id: "fixture",
                reasoning: false,
                input: ["text"],
                contextWindow: 64000,
                maxTokens: 2048,
              },
            ],
          },
        ],
        modelRef: { providerId: "background-fixture", modelId: "fixture" },
        authPath: join(profile, "auth.json"),
        modelsPath: join(profile, "models.json"),
        sessionDir: join(profile, "sessions"),
        piSessionId: randomUUID(),
        initialMessages: [],
        modules: [
          {
            entry: realmModule,
            engines: { pi: VERSION },
            bundle: {
              providerId: "realm",
              extensionId: "model-owner",
              revision: "v1",
              configurationRevision: "v1",
              source: null,
              runtimeModule: {
                pluginId: "fixture.model-owner",
                entry: "model-realm.mjs",
                revision: "v1",
              },
              contracts: [{ id: "tau.engine.pi", major: 1, minMinor: 0 }],
              resources: [],
            },
          },
        ],
        resources: {
          extensions: manifest.pi.extensions.map(entry => join(original.installedPath, entry)),
          skills: [],
          prompts: [],
          themes: [],
        },
        desktop: {
          bridgedNames: [],
          hostToolsOnly: false,
          dynamicPrompt: true,
          retryMaxRetries: 0,
        },
      },
    });
    await session.setActiveTools(["subagent"]);
    await session.prompt("Start the verification background run.", { inputId: randomUUID() });
    const entries = readFileSync(session.sessionFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(line => JSON.parse(line));
    const result = entries.find(
      entry =>
        entry.type === "message" &&
        entry.message?.role === "toolResult" &&
        entry.message.toolName === "subagent"
    )?.message;
    const realm = entries.find(
      entry => entry.type === "custom" && entry.customType === "native-model-realm-proof"
    )?.data;
    assert(
      realm?.parentUnchanged && realm?.samePid && realm?.separateRealmRegistered,
      "Model realm ownership evidence is missing"
    );
    report.checks.parentModelRegistrationRemainsUntouched = true;
    report.checks.samePidSeparateRealmRestoresItsModels = true;
    writeFileSync(join(output, "launch-result.json"), JSON.stringify(result, null, 2));
    assert(
      result && !result.isError && result.details?.asyncDir,
      "Original package did not start a background runner; see launch-result.json"
    );
    job = result.details;
    const inside = relative(profile, resolve(job.asyncDir));
    assert(
      inside && !inside.startsWith("..") && !isAbsolute(inside),
      "Background artifacts escaped the isolated profile"
    );
    report.checks.originalPackageStartsBackgroundRunner = true;
    finalStatus = await waitForTerminal();
    writeFileSync(join(output, "status.json"), JSON.stringify(finalStatus, null, 2));
    assert.equal(finalStatus.state, "complete", finalStatus.error);
    assert(
      requests.some(request => request.child),
      "No actual child model request was observed"
    );
    report.checks.backgroundRunnerActuallyCallsChildModel = true;
    assert(
      requests.every(request => request.owner && request.authMatches),
      "A parent or child used another runtime's provider snapshot"
    );
    report.checks.parentAndChildUseTheirOwnProviderSnapshot = true;
    report.checks.originalBackgroundWorkflowCompletes = true;
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.errors.push({ name: error.name, message: error.message });
    if (job && !terminal(status())) {
      try {
        await session.prompt("Stop the verification background run.", { inputId: randomUUID() });
        finalStatus = await waitForTerminal();
      } catch (cleanup) {
        report.errors.push({ cleanup: cleanup.message });
      }
    }
  } finally {
    try {
      await session?.dispose();
    } catch (error) {
      report.errors.push({ cleanup: error.message });
    }
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    const runner = status();
    if (runner?.pid) {
      const observedExit = await new Promise(resolve => {
        const check = () => {
          try {
            process.kill(runner.pid, 0);
          } catch (error) {
            if (error.code === "ESRCH") {
              clearInterval(poll);
              clearTimeout(timeout);
              resolve(true);
            }
          }
        };
        const poll = setInterval(check, 250);
        const timeout = setTimeout(() => {
          clearInterval(poll);
          resolve(false);
        }, 15000);
        check();
      });
      report.checks.runnerExitObserved = observedExit;
      if (!observedExit) {
        report.status = "failed";
        report.errors.push({
          cleanup: "Native background runner exit not observed",
          pid: runner.pid,
        });
      }
    }
    report.modelRequests = requests;
    if (job) report.runnerState = status()?.state;
    report.finishedAt = new Date().toISOString();
    save();
    console.log(JSON.stringify(report, null, 2));
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--shared-home-stress")) {
    const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    await buildAgentRuntimeVerification(desktop);
    const shared = mkdtempSync(join(tmpdir(), "tau-shared-native-home-"));
    const results = await Promise.all(
      Array.from({ length: 4 }, (_value, index) =>
        verifyBackground({
          mode: "node-shared-" + index,
          label: "owner-" + index,
          agentDir: shared,
          skipBuild: true,
        })
      )
    );
    const summary = {
      runId: randomUUID(),
      status: results.every(result => result.status === "passed" && !result.errors.length)
        ? "passed"
        : "failed",
      sharedAgentDir: shared,
      results: results.map(result => ({
        runId: result.runId,
        mode: result.mode,
        status: result.status,
        checks: result.checks,
        errors: result.errors,
      })),
    };
    mkdirSync(join(desktop, "output/agent-runtime-background-shared"), { recursive: true });
    writeFileSync(
      join(desktop, "output/agent-runtime-background-shared/report.json"),
      JSON.stringify(summary, null, 2) + "\n"
    );
    if (summary.status !== "passed") process.exitCode = 1;
  } else {
    const result = await verifyBackground(
      process.argv.includes("--literal-key")
        ? { mode: "node-literal-key", apiKey: "!tau-literal-key-" + randomUUID() }
        : {}
    );
    if (result.status !== "passed" || result.errors.length) process.exitCode = 1;
  }
}
