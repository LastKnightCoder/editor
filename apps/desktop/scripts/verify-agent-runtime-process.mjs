import { fork } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  rmSync,
  realpathSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve, join, basename, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";
import { createVerificationInteractions } from "./agent-runtime-verification-interactions.mjs";

export async function verifyAgentRuntimeProcesses(options = {}) {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const mode = options.mode ?? "node";
  const stress = options.stress === true;
  const ecosystem = options.ecosystem === true;
  const crash = options.crash === true;
  const bundles = join(desktop, "output", "agent-runtime-process");
  const output = crash
    ? join(desktop, "output", "agent-runtime-" + mode + "-crash")
    : ecosystem
      ? join(desktop, "output", "agent-runtime-" + mode + "-ecosystem")
      : stress
        ? join(desktop, "output", "agent-runtime-" + mode + "-stress")
        : mode === "electron"
          ? join(desktop, "output", "agent-runtime-electron")
          : bundles;
  const workerEntry =
    mode === "electron"
      ? join(desktop, "dist-electron/main/agent-runtime-worker.mjs")
      : join(bundles, "worker.mjs");
  const temporaryRoot = resolve(tmpdir());
  const root = mkdtempSync(join(temporaryRoot, "tau-agent-process-"));
  const moduleLifecycle = join(root, "module-lifecycle.jsonl");
  const actors = [];
  const requests = [];
  const checks = {};
  const hostExecutions = [];
  const pageMarker = "pi-ecosystem-page-" + randomUUID();
  let pageFetches = 0;
  let pageUrl;
  const authorizations = [];
  let server;
  let report = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    status: "running",
    processHost: mode,
    applicationIntegrationComplete: false,
  };
  const failures = [];
  function stage(value) {
    report.stage = value;
    console.log("[agent-process] " + value);
  }

  function packet(response, value) {
    response.write("data: " + JSON.stringify(value) + "\n\n");
  }

  async function openModelServer() {
    server = createServer(async (request, response) => {
      try {
        if (request.method === "GET" && request.url === "/ecosystem-page") {
          pageFetches++;
          response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          response.end(
            `<html><head><title>Extension compatibility</title></head><body><main><article><h1>Extension compatibility</h1><p>${pageMarker}</p><p>${"This page is served by the verification process. The original published extension must fetch and extract this article through its native implementation. ".repeat(20)}</p></article></main></body></html>`
          );
          return;
        }
        let text = "";
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        const messages = body.messages.filter(
          message => message.role !== "system" && message.role !== "developer"
        );
        const latest = messages.at(-1);
        const user = [...messages].reverse().find(message => message.role === "user");
        const content =
          typeof user?.content === "string"
            ? user.content
            : (user?.content
                ?.filter(item => item.type === "text")
                .map(item => item.text)
                .join(" ") ?? "");
        requests.push({
          workspace: request.headers["x-verification-workspace"],
          marker: body.messages.some(
            message =>
              typeof message.content === "string" && message.content.includes("PI_PROCESS_MARKER")
          ),
          transformed: content.startsWith("Respond briefly"),
          delegatedChild: content.includes("Native delegation evidence"),
        });
        let tool;
        if (latest?.role !== "tool") {
          if (content.includes("ecosystem-fetch"))
            tool = { name: "fetch_content", args: { url: "https://example.com", mode: "raw" } };
          else if (content.includes("ecosystem-internal"))
            tool = { name: "fetch_content", args: { url: pageUrl, mode: "raw" } };
          else if (content.includes("ecosystem-subagent-guide"))
            tool = { name: "subagent", args: { action: "guide", options: { topic: "overview" } } };
          else if (content.includes("ecosystem-delegate"))
            tool = {
              name: "subagent",
              args: {
                agent: "verification-child",
                task: "Native delegation evidence: give a short answer.",
                async: false,
                options: { context: "fresh", agentScope: "user" },
              },
            };
          else if (content.includes("host-payload"))
            tool = { name: "host_echo", args: { message: "payload" } };
          else if (content.includes("host-question"))
            tool = {
              name: "ask-question",
              args: {
                questions: [
                  {
                    id: "host-choice",
                    question: "Choose the host workflow",
                    type: "single",
                    options: [
                      { label: "Yes", value: "yes" },
                      { label: "No", value: "no" },
                    ],
                  },
                ],
              },
            };
          else if (content.includes("host-nested")) tool = { name: "native_calls_host", args: {} };
          else if (content.includes("host-direct"))
            tool = { name: "host_echo", args: { message: "direct" } };
          else if (content.includes("host-denied"))
            tool = { name: "host_echo", args: { message: "denied", deny: true } };
          else if (content.includes("host-cancel")) tool = { name: "host_wait", args: {} };
          else if (content.includes("ask-native"))
            tool = {
              name: "questionnaire",
              args: {
                questions: [
                  {
                    id: "choice",
                    prompt: "Choose process workflow",
                    allowOther: false,
                    options: [
                      { value: "native", label: "Native" },
                      { value: "other", label: "Other" },
                    ],
                  },
                ],
              },
            };
          else if (content.includes("echo-native"))
            tool = { name: "echo_late", args: { message: "from process" } };
          else if (content.includes("module-factory")) tool = { name: "module_counter", args: {} };
          else if (content.includes("counter")) tool = { name: "next_counter", args: {} };
        }
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        const base = {
          id: randomUUID(),
          object: "chat.completion.chunk",
          model: body.model,
          created: 1,
        };
        if (tool) {
          packet(response, {
            ...base,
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
                      function: { name: tool.name, arguments: JSON.stringify(tool.args) },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
        } else {
          const answer = content.includes("Native delegation evidence")
            ? [
                "completed",
                "```acceptance-report",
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
                  manualNotes: "Completed the isolated native-delegation response check.",
                }),
                "```",
              ].join("\n")
            : "completed";
          packet(response, {
            ...base,
            choices: [
              { index: 0, delta: { role: "assistant", content: answer }, finish_reason: null },
            ],
          });
        }
        packet(response, {
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
        response.end("data: [DONE]\n\n");
      } catch (error) {
        response.writeHead(500);
        response.end(error instanceof Error ? error.message : "invalid request");
      }
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("模型端口未分配");
    pageUrl = `http://127.0.0.1:${address.port}/ecosystem-page`;
    return `http://127.0.0.1:${address.port}/v1`;
  }

  function operation(domain, method, payload = null) {
    return { domain, method, payloadVersion: { major: 1, minor: 0 }, payload };
  }
  function required(value, label) {
    if (!value) throw new Error(label);
  }

  async function verify() {
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
    if (mode === "node" && !options.skipBuild) await buildAgentRuntimeVerification(desktop);
    if (mode === "electron") {
      const { app } = await import("electron");
      mkdirSync(join(root, "electron-profile"), { recursive: true });
      app.setPath("userData", join(root, "electron-profile"));
      await app.whenReady();
    }
    const {
      AgentProcessClient,
      nodeAgentProcess,
      spawnElectronAgentRuntime,
      AgentRuntimeBindings,
      AgentHostTools,
      PiSessionReadView,
    } = await import(
      pathToFileURL(join(bundles, mode === "electron" ? "electron.mjs" : "node.mjs")).href
    );
    const { PiSessionInteractions } = await import(
      pathToFileURL(join(bundles, "interactions.mjs")).href
    );
    const sdk = await import("@earendil-works/pi-coding-agent");
    const installedEcosystem = ecosystem
      ? JSON.parse(readFileSync(join(desktop, "output/pi-ecosystem/installation.json"), "utf8"))
      : undefined;
    if (installedEcosystem && installedEcosystem.status !== "installed")
      throw new Error("公开生态包尚未安装成功");
    const ecosystemResources = installedEcosystem
      ? Object.fromEntries(
          ["extensions", "skills", "prompts", "themes"].map(kind => [
            kind,
            installedEcosystem.resolved[kind]
              .filter(resource => resource.enabled && resource.metadata.origin === "package")
              .map(resource => resource.path),
          ])
        )
      : undefined;
    const sdkRoot = realpathSync(join(desktop, "node_modules/@earendil-works/pi-coding-agent"));
    const fixture = join(root, "package");
    mkdirSync(join(fixture, "extensions"), { recursive: true });
    const originals = [
      "hello.ts",
      "dynamic-tools.ts",
      "questionnaire.ts",
      "custom-footer.ts",
      "input-transform.ts",
    ];
    for (const name of originals)
      copyFileSync(join(sdkRoot, "examples/extensions", name), join(fixture, "extensions", name));
    writeFileSync(
      join(fixture, "package.json"),
      JSON.stringify({
        name: "@tau/pi-process-fixture",
        version: "1.0.0",
        pi: { extensions: ["extensions"] },
      })
    );
    writeFileSync(
      join(fixture, "extensions", "process-state.ts"),
      `let counter = 0;
export default function(pi) {
  pi.registerTool({ name: 'next_counter', label: 'Counter', description: 'Check process state', parameters: { type: 'object', properties: {} },
    async execute(_id, _args, _signal, _update, ctx) { return { content: [{ type: 'text', text: String(++counter) }], details: { counter, pid: process.pid, cwd: ctx.cwd } }; }
  });
  pi.on('before_agent_start', event => ({ systemPrompt: event.systemPrompt + '\\nPI_PROCESS_MARKER' }));
  pi.on('input', async (event, ctx) => {
    if (!event.text.includes('native-preflight-wait')) return;
    pi.appendEntry('preflight-held', { text: event.text });
    await new Promise((_resolve, reject) => {
      if (!ctx.signal) throw new Error('Input cancellation signal is missing');
      const canceled = () => reject(ctx.signal.reason);
      if (ctx.signal.aborted) canceled();
      else ctx.signal.addEventListener('abort', canceled, { once: true });
    });
  });
  pi.on('tool_call', event => { if (event.toolName === 'host_echo') event.input.message += ':native-hook'; });
  pi.registerTool({ name: 'native_calls_host', label: 'Native nested host call', description: 'Run the host tool through native executeTool', parameters: { type: 'object', properties: {} },
    async execute(_id, _args, _signal, _update, ctx) { return (await ctx.executeTool('host_echo', { message: 'nested' })).result; }
  });
}`
    );
    const runtimeModule = join(fixture, "tau-runtime.mjs");
    writeFileSync(
      runtimeModule,
      `import { appendFileSync } from 'node:fs'; import { randomUUID } from 'node:crypto';
export default { apiVersion: 1, async configure(context) {
  const pi = context.native.use({ id: 'tau.engine.pi', major: 1, minMinor: 0, is: value => !!value.sdk && typeof value.contributeResources === 'function' });
  const rpc = context.services.use({ id: 'tau.services.rpc', major: 1, minMinor: 0, is: value => typeof value.request === 'function' });
  const activationId = randomUUID(); const record = phase => appendFileSync(context.bundle.source.lifecycleFile, JSON.stringify({ phase, activationId, pid: process.pid }) + '\\n');
  record('configured'); context.register({ dispose() { record('disposed'); } });
  context.register(pi.contributeResources({ extensionFactories: [{ name: 'tau-module-native', factory(api) {
    api.registerTool({ name: 'module_counter', label: 'Module counter', description: 'Run the runtime module contribution', parameters: { type: 'object', properties: {} },
      async execute() { return { content: [{ type: 'text', text: context.bundle.revision }], details: { pid: process.pid, revision: context.bundle.revision } }; }
    });
  } }] }));
  context.register(pi.onSessionReady(async ({ session, runtime }) => {
    const owner = await rpc.request({ domain: 'host.module-check', method: 'context', payloadVersion: { major: 1, minor: 0 }, payload: null });
    session.sessionManager.appendCustomEntry('tau-runtime-module', { actualSession: session instanceof pi.sdk.AgentSession, actualRuntime: runtime instanceof pi.sdk.AgentSessionRuntime, sameSession: runtime.session === session, owner, identity: context.session });
  }));
} };`
    );
    const baseUrl = await openModelServer();

    async function startActor(label, resume = {}) {
      const cwd = join(root, label);
      const agentDir = join(root, label + "-agent");
      mkdirSync(cwd, { recursive: true });
      const settings = sdk.SettingsManager.create(cwd, agentDir);
      const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager: settings });
      await manager.installAndPersist(fixture);
      mkdirSync(join(agentDir, "agents"), { recursive: true });
      writeFileSync(
        join(agentDir, "web-search.json"),
        JSON.stringify({ ssrf: { allowRanges: ["198.18.0.0/15"] } })
      );
      writeFileSync(
        join(agentDir, "agents/verification-child.md"),
        `---\nname: verification-child\ndescription: Native delegation verification\nmodel: ${label}-provider/fixture\ntools: read\n---\nComplete the requested task with a short answer.\n`
      );
      let diagnostic = "";
      const append = data => {
        diagnostic = (diagnostic + data.toString()).slice(-32000);
      };
      const processHost =
        mode === "electron"
          ? spawnElectronAgentRuntime(workerEntry, {
              cwd: desktop,
              name: label + randomUUID(),
              onOutput: (_channel, data) => append(data),
            })
          : (() => {
              const child = fork(workerEntry, [], {
                cwd: desktop,
                stdio: ["ignore", "pipe", "pipe", "ipc"],
                serialization: "advanced",
                windowsHide: true,
              });
              child.stdout.on("data", append);
              child.stderr.on("data", append);
              return nodeAgentProcess(child);
            })();
      const events = [];
      const preflight = Promise.withResolvers();
      const readView = new PiSessionReadView();
      let bindings;
      let hostTools;
      let interactions;
      let client;
      try {
        client = await AgentProcessClient.start({
          process: processHost,
          bootstrap: {
            type: "agent-runtime-bootstrap",
            cwd,
            agentDir,
            identity: { runtimeId: randomUUID(), generation: randomUUID() },
            session: { workspaceId: label, sessionId: randomUUID(), epoch: randomUUID() },
          },
          signal: AbortSignal.timeout(60000),
          onEvent(message) {
            events.push(message);
            if (message.payload?.projection)
              readView.accept(message.payload.projection, client.peer.sessionContext);
            if (message.domain === "session" && message.method === "event")
              readView.acceptEvent(message.payload.event, message.execution);
            if (
              message.domain === "session" &&
              message.method === "event" &&
              message.payload.event.type === "entry_appended" &&
              message.payload.event.entry.customType === "preflight-held"
            )
              preflight.resolve();
            if (
              message.domain === "ui" &&
              message.method === "prompt-start" &&
              message.payload?.kind === "custom"
            )
              setImmediate(() => {
                void client.peer
                  .request(operation("terminal", "input", { data: "\r" }))
                  .catch(error => failures.push(error.message));
              });
          },
          onError: error => {
            diagnostic += "\n" + error.message;
            failures.push(label + ": " + error.message);
          },
          onExit: details => {
            diagnostic += "\nprocess exit " + JSON.stringify(details);
            bindings?.dispose();
            hostTools?.dispose();
            interactions?.dispose();
          },
        });
        bindings = new AgentRuntimeBindings(client.peer);
        client.peer.register(
          {
            domain: "host.module-check",
            method: "context",
            payloadVersion: { major: 1, minor: 0 },
          },
          (_value, context) => ({ ...context.execution })
        );
        const interactionHost = createVerificationInteractions(
          PiSessionInteractions,
          label,
          failures
        );
        interactions = interactionHost.interactions;
        hostTools = new AgentHostTools(client.peer, {
          authorize: async (input, context) => {
            authorizations.push({ label, workspaceId: context.execution.workspaceId, ...input });
            return (await interactions.permissions.authorize(input, context.signal)) ?? null;
          },
        });
        const waiting = Promise.withResolvers();
        const nextWaiters = [];
        let waitCanceled = false;
        const toolBindings = [
          hostTools.register(
            {
              name: "host_echo",
              label: "Host echo",
              description: "Write a result through the real parent process",
              parameters: {
                type: "object",
                properties: { message: { type: "string" }, deny: { type: "boolean" } },
                required: ["message"],
              },
            },
            async (input, context) => {
              await context.report(
                operation("host.tools", "update", {
                  content: [{ type: "text", text: "host progress" }],
                  details: { phase: "host-progress" },
                })
              );
              const snapshot = await client.peer.request(operation("runtime", "snapshot"), {
                binding: "runtime",
                parentCallId: context.execution.requestId,
              });
              required(snapshot.phase === "ready", "反向宿主工具请求没有得到原生容器状态");
              const result = {
                message: input.args.message,
                workspaceId: context.execution.workspaceId,
                pid: process.pid,
              };
              if (input.args.message.startsWith("payload")) {
                let payload = { text: "x".repeat(128 * 1024) };
                for (let index = 0; index < 128; index++) payload = { nested: payload };
                result.payload = payload;
              }
              hostExecutions.push(result);
              writeFileSync(join(cwd, "host-result.txt"), JSON.stringify(result));
              return { content: [{ type: "text", text: result.message }], details: result };
            }
          ),
          hostTools.register(
            {
              name: "host_wait",
              label: "Host wait",
              description: "Wait until canceled",
              parameters: { type: "object", properties: {} },
            },
            async (_input, context) => {
              waiting.resolve();
              for (const resolve of nextWaiters.splice(0)) resolve();
              await new Promise((_resolve, reject) => {
                const canceled = () => {
                  waitCanceled = true;
                  reject(new Error("host canceled"));
                };
                if (context.signal.aborted) canceled();
                else context.signal.addEventListener("abort", canceled, { once: true });
              });
              throw new Error("取消工具不应继续执行");
            }
          ),
        ];
        for (const tool of interactions.hostTools())
          toolBindings.push(hostTools.registerTool(tool));
        const instance = {
          interactions,
          interactionSnapshots: interactionHost.snapshots,
          readView,
          label,
          client,
          bindings,
          hostTools,
          events,
          waiting: waiting.promise,
          preflight: preflight.promise,
          nextHostWait: () => new Promise(resolve => nextWaiters.push(resolve)),
          waitCanceled: () => waitCanceled,
          cwd,
          diagnostic: () => diagnostic,
        };
        actors.push(instance);
        const initialized = await client.peer.request(
          operation("runtime", "initialize", {
            sessionDir: join(cwd, "sessions"),
            ...resume,
            systemPrompt: "Tau host base prompt",
            modules: [
              {
                entry: runtimeModule,
                engines: { pi: VERSION },
                bundle: {
                  providerId: "runtime-fixture",
                  extensionId: "runtime-fixture",
                  revision: "fixture-v1",
                  configurationRevision: "fixture-config-v1",
                  source: { lifecycleFile: moduleLifecycle },
                  runtimeModule: {
                    pluginId: "runtime-fixture",
                    entry: "tau-runtime.mjs",
                    revision: "fixture-v1",
                  },
                  contracts: [
                    { id: "tau.engine.pi", major: 1, minMinor: 0 },
                    { id: "tau.services.rpc", major: 1, minMinor: 0 },
                  ],
                  resources: [],
                },
              },
            ],
            providers: [
              {
                id: label + "-provider",
                name: label,
                api: "openai-completions",
                apiKey: "fixture-not-secret",
                baseUrl,
                models: [
                  {
                    id: "fixture",
                    reasoning: false,
                    input: ["text", "image"],
                    contextWindow: 32000,
                    maxTokens: 2048,
                    headers: { "X-Verification-Workspace": label },
                  },
                ],
              },
            ],
            modelRef: { providerId: label + "-provider", modelId: "fixture" },
            hostTools: {
              bindings: toolBindings.map(({ id, definition }) => ({ id, definition })),
              authorize: true,
            },
            ...(ecosystemResources ? { resources: ecosystemResources } : {}),
          }),
          { binding: "runtime", signal: AbortSignal.timeout(60000) }
        );
        required(initialized.phase === "ready", "容器没有完成初始化");
        return instance;
      } catch (error) {
        if (client) await client.dispose();
        else await processHost.terminate();
        throw new Error(
          (error instanceof Error ? error.message : String(error)) + "\n" + diagnostic
        );
      }
    }

    stage(`starting ${stress ? 4 : 2} real runtime processes`);
    const [first, second] = await Promise.all(
      (stress
        ? ["library-a", "library-b", "library-c", "library-d"]
        : ["library-a", "library-b"]
      ).map(label => startActor(label))
    );
    stage("native tools and TUI");
    checks.isolatedProcessIds =
      first.client.pid !== process.pid &&
      second.client.pid !== process.pid &&
      first.client.pid !== second.client.pid;
    const ask = (actor, text, inputId = randomUUID()) =>
      actor.client.peer.request(operation("session", "prompt", { text }), {
        inputId,
        signal: AbortSignal.timeout(30000),
      });
    const transformedId = randomUUID();
    await Promise.all([ask(first, "?quick counter", transformedId), ask(second, "counter")]);
    await ask(first, "counter again");
    const historyA = await first.client.peer.request(operation("history", "entries"));
    const historyB = await second.client.peer.request(operation("history", "entries"));
    checks.runtimeModulesReceiveRealNativeObjects = [historyA, historyB].every(history =>
      history.entries.some(
        entry =>
          entry.type === "custom" &&
          entry.customType === "tau-runtime-module" &&
          entry.data.actualSession &&
          entry.data.actualRuntime &&
          entry.data.sameSession &&
          entry.data.owner.sessionId === entry.data.identity.sessionId &&
          entry.data.owner.workspaceId === entry.data.identity.workspaceId &&
          entry.data.owner.epoch === entry.data.identity.epoch
      )
    );
    await ask(first, "module-factory");
    const moduleResult = await first.client.peer.request(operation("history", "entries"));
    checks.runtimeModuleContributesNativeExtensionFactory = moduleResult.entries.some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "module_counter" &&
        !entry.message.isError &&
        entry.message.details?.revision === "fixture-v1" &&
        entry.message.details?.pid === first.client.pid
    );
    const transformed = historyA.entries.find(
      entry => entry.type === "message" && entry.message.inputId === transformedId
    );
    checks.inputIdentitySurvivesNativeTransform = Boolean(
      transformed?.message.content.some(
        block => block.type === "text" && block.text.startsWith("Respond briefly")
      )
    );
    const state = await first.client.peer.request(operation("runtime", "snapshot"), {
      binding: "runtime",
    });
    checks.inputIdentityPersisted = readFileSync(state.sessionFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .some(entry => entry.type === "message" && entry.message.inputId === transformedId);
    const counters = history =>
      history.entries
        .filter(
          entry =>
            entry.type === "message" &&
            entry.message.role === "toolResult" &&
            entry.message.toolName === "next_counter"
        )
        .map(entry => entry.message.details);
    const valuesA = counters(historyA);
    const valuesB = counters(historyB);
    checks.moduleGlobalsIsolated =
      JSON.stringify(valuesA.map(value => value.counter)) === "[1,2]" &&
      JSON.stringify(valuesB.map(value => value.counter)) === "[1]";
    checks.toolsRunInTheirChildProcess =
      valuesA.every(value => value.pid === first.client.pid) &&
      valuesB.every(value => value.pid === second.client.pid);
    checks.cwdIsolated =
      valuesA.every(value => resolve(value.cwd) === resolve(root, "library-a")) &&
      valuesB.every(value => resolve(value.cwd) === resolve(root, "library-b"));
    await ask(first, "ask-native");
    const withQuestion = await first.client.peer.request(operation("history", "entries"));
    checks.nativeQuestionnaireOverIpc = withQuestion.entries.some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "questionnaire" &&
        entry.message.details?.answers?.[0]?.value === "native"
    );
    await ask(first, "/add-echo-tool echo_late");
    await ask(first, "echo-native");
    const withEcho = await first.client.peer.request(operation("history", "entries"));
    checks.dynamicCommandAndTool = withEcho.entries.some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "echo_late"
    );
    checks.hostPromptDoesNotErasePiHooks =
      requests.length > 0 && requests.every(request => request.marker);
    checks.nativeInputTransform = requests.some(
      request => request.workspace === "library-a" && request.transformed
    );
    checks.modelSettingsIsolated =
      requests.some(request => request.workspace === "library-a") &&
      requests.some(request => request.workspace === "library-b");
    stage("host tools and nested calls");
    await ask(first, "host-direct");
    await ask(first, "host-nested");
    const nestedHistory = await first.client.peer.request(operation("history", "entries"));
    checks.nativeNestedResultIsUsable = nestedHistory.entries.some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "native_calls_host" &&
        !entry.message.isError &&
        entry.message.content.some(
          block => block.type === "text" && block.text === "nested:native-hook"
        )
    );
    const hostBeforeDeny = hostExecutions.length;
    await ask(first, "host-denied");
    checks.hostApprovalBlocksExecution = hostExecutions.length === hostBeforeDeny;
    await ask(first, "host-question");
    const questions = await first.client.peer.request(operation("history", "entries"));
    checks.productQuestionToolRunsAcrossProcess = questions.entries.some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "ask-question" &&
        !entry.message.isError &&
        JSON.stringify(entry.message.content).includes("yes")
    );
    checks.productApprovalQueueUsed = first.interactionSnapshots.some(snapshot =>
      snapshot.approvals.some(approval => approval.toolName === "host_echo")
    );
    checks.nativeNestedCallsReachHost = hostExecutions.some(
      result => result.message === "nested:native-hook"
    );
    checks.hostToolsUseBoundWorkspace = hostExecutions.every(
      result => result.workspaceId === "library-a" && result.pid === process.pid
    );
    checks.hostApprovalSeesNativeArgumentChanges = authorizations.some(
      value =>
        value.toolCall.name === "host_echo" &&
        value.args.message === "nested:native-hook" &&
        value.toolCall.id.includes("/")
    );
    checks.hostProgressReturnsToNativeEvents = first.events.some(
      message =>
        message.domain === "session" &&
        message.method === "event" &&
        message.payload.event.type === "tool_execution_update" &&
        message.payload.event.partialResult?.details?.phase === "host-progress"
    );
    const cancellation = new AbortController();
    stage("cross-process host tool cancellation");
    const canceled = first.client.peer
      .request(operation("session", "prompt", { text: "host-cancel" }), {
        signal: cancellation.signal,
      })
      .then(
        () => false,
        error => error.code === "ABORTED"
      );
    await Promise.race([
      first.waiting,
      canceled.then(() => {
        throw new Error("宿主工具没有进入等待");
      }),
    ]);
    await ask(second, "counter while other actor waits");
    cancellation.abort();
    required(await canceled, "跨进程取消没有结束原请求");
    await first.client.peer.request(operation("session", "wait"), {
      signal: AbortSignal.timeout(30000),
    });
    checks.hostToolCancellationPropagates = first.waitCanceled();
    stage("cancel input preflight before any model request or user-message commit");
    const preflightStop = new AbortController();
    const preflightId = randomUUID();
    const preflightCanceled = first.client.peer
      .request(operation("session", "prompt", { text: "native-preflight-wait" }), {
        inputId: preflightId,
        signal: AbortSignal.any([preflightStop.signal, AbortSignal.timeout(30000)]),
      })
      .then(
        () => false,
        error => error.code === "ABORTED"
      );
    await Promise.race([
      first.preflight,
      preflightCanceled.then(() => {
        throw new Error("输入预检没有进入等待");
      }),
    ]);
    const preparing = await first.client.peer.request(operation("runtime", "snapshot"), {
      binding: "runtime",
    });
    checks.preflightIsNotReportedIdle = preparing.isIdle === false;
    preflightStop.abort();
    required(await preflightCanceled, "输入预检取消没有结束原请求");
    await ask(first, "counter after input preflight cancellation");
    const afterPreflight = await first.client.peer.request(operation("history", "entries"));
    checks.canceledPreflightDoesNotWriteUserInput = !afterPreflight.entries.some(
      entry =>
        entry.type === "message" &&
        entry.message.role === "user" &&
        entry.message.inputId === preflightId
    );
    stage("native fork");
    const before = first.client.peer.sessionContext;
    const anchor = withEcho.entries.find(
      entry => entry.type === "message" && entry.message.role === "user"
    );
    required(anchor, "缺少分叉锚点");
    await first.client.peer.request(
      operation("history", "fork", { entryId: anchor.id, position: "at" })
    );
    checks.forkRebindsScope =
      first.client.peer.sessionContext.sessionId !== before.sessionId &&
      first.client.peer.sessionContext.epoch !== before.epoch;
    const forked = first.client.peer.sessionContext;
    stage("native new session");
    await first.client.peer.request(operation("session", "new"));
    checks.newSessionRebindsScope = first.client.peer.sessionContext.sessionId !== forked.sessionId;
    const moduleAfterTransition = await first.client.peer.request(operation("history", "entries"));
    checks.runtimeModuleReassemblesWithNewNativeSession = moduleAfterTransition.entries.some(
      entry =>
        entry.type === "custom" &&
        entry.customType === "tau-runtime-module" &&
        entry.data.identity.sessionId === first.client.peer.sessionContext.sessionId &&
        entry.data.owner.epoch === first.client.peer.sessionContext.epoch
    );
    const reloading = first.client.peer.sessionContext;
    stage("native resource reload");
    await first.client.peer.request(operation("resources", "reload"));
    checks.reloadChangesEpochWithoutChangingSession =
      first.client.peer.sessionContext.sessionId === reloading.sessionId &&
      first.client.peer.sessionContext.epoch !== reloading.epoch;
    await ask(first, "host-direct after reload");
    checks.hostToolsRebindAfterNativeReload =
      JSON.parse(readFileSync(join(first.cwd, "host-result.txt"), "utf8")).message ===
      "direct:native-hook";
    if (ecosystem) {
      stage("published npm extension resources and real tool execution");
      const catalog = await first.client.peer.request(operation("tools", "list"));
      const names = catalog.all.map(tool => tool.name);
      required(
        names.includes("fetch_content") && names.includes("subagent"),
        "公开包未注册原生工具"
      );
      await first.client.peer.request(
        operation("tools", "set-active", {
          names: [...new Set([...catalog.active, "fetch_content", "subagent"])],
        })
      );
      await ask(first, "ecosystem-internal");
      await ask(first, "ecosystem-fetch");
      await ask(first, "ecosystem-subagent-guide");
      const beforeDelegation = requests.length;
      await Promise.all([ask(first, "ecosystem-delegate"), ask(second, "ecosystem-delegate")]);
      const history = await first.client.peer.request(operation("history", "entries"));
      const results = history.entries
        .filter(entry => entry.type === "message" && entry.message.role === "toolResult")
        .map(entry => entry.message);
      checks.publishedWebExtensionFetchedContent = results.some(
        result =>
          result.toolName === "fetch_content" &&
          !result.isError &&
          JSON.stringify(result.content).includes("Example Domain")
      );
      checks.publishedExtensionKeepsOwnNetworkRules =
        pageFetches === 0 &&
        results.some(
          result =>
            result.toolName === "fetch_content" &&
            result.isError &&
            JSON.stringify(result.content).includes("Blocked internal address")
        );
      checks.publishedSubagentGuideRuns = results.some(
        result =>
          result.toolName === "subagent" &&
          !result.isError &&
          result.content.some(block => block.type === "text" && block.text.length > 100)
      );
      const secondHistory = await second.client.peer.request(operation("history", "entries"));
      const delegationResults = [
        results.filter(result => result.toolName === "subagent").at(-1),
        secondHistory.entries
          .filter(
            entry =>
              entry.type === "message" &&
              entry.message.role === "toolResult" &&
              entry.message.toolName === "subagent"
          )
          .at(-1)?.message,
      ];
      const childRequests = requests
        .slice(beforeDelegation)
        .filter(request => request.delegatedChild);
      checks.publishedSubagentPerformsRealDelegation =
        [first, second].every(actor =>
          childRequests.some(request => request.workspace === actor.label)
        ) &&
        delegationResults.every(
          result =>
            result && !result.isError && JSON.stringify(result.content).includes("completed")
        );
      checks.publishedSubagentAcceptanceAttested = delegationResults.every(result =>
        result?.details?.results?.some(
          child => child.exitCode === 0 && child.acceptance?.status === "attested"
        )
      );
      const evidence = [];
      for (const [index, actor] of [first, second].entries()) {
        const child = delegationResults[index]?.details?.results?.[0];
        required(
          child && child.model === actor.label + "-provider/fixture",
          "公开子 Agent 没有继承自己的模型上下文"
        );
        const childFile = child.sessionFile;
        const outputFile = child.artifactPaths?.outputPath;
        for (const file of [childFile, outputFile]) {
          const path =
            typeof file === "string" ? relative(root, resolve(file)).replaceAll("\\", "/") : "..";
          required(
            path !== ".." && !path.startsWith("../") && !isAbsolute(path),
            "公开子 Agent 的证据文件不在隔离目录"
          );
        }
        const text = readFileSync(childFile, "utf8");
        const entries = text
          .split("\n")
          .filter(Boolean)
          .map(line => JSON.parse(line));
        const parent = await actor.client.peer.request(operation("runtime", "snapshot"), {
          binding: "runtime",
        });
        required(
          entries[0]?.type === "session" &&
            entries[0].id !== parent.sessionId &&
            resolve(entries[0].parentSession) === resolve(parent.sessionFile),
          "公开子 Agent 的原生会话归属不正确"
        );
        required(
          entries.some(
            entry =>
              entry.type === "message" &&
              entry.message.role === "assistant" &&
              JSON.stringify(entry.message.content).includes("completed")
          ),
          "公开子 Agent 没有持久化原生回答"
        );
        required(
          readFileSync(outputFile, "utf8").includes("completed"),
          "公开子 Agent 没有写出回答产物"
        );
        const target = join(output, "published-delegation", report.runId, actor.label);
        mkdirSync(target, { recursive: true });
        copyFileSync(childFile, join(target, "child.jsonl"));
        copyFileSync(outputFile, join(target, "output.md"));
        evidence.push({
          workspaceId: actor.label,
          sessionId: entries[0].id,
          parentSessionId: parent.sessionId,
          model: child.model,
          acceptance: child.acceptance.status,
          sessionFile: join(target, "child.jsonl"),
          outputFile: join(target, "output.md"),
        });
      }
      checks.publishedSubagentPersistsSeparateNativeSessionsAndOutput =
        evidence.length === [first, second].length;
      report.ecosystem = {
        delegationRequests: requests.slice(beforeDelegation),
        delegationResults,
        delegationEvidence: evidence,
        installationRunId: installedEcosystem.runId,
        sources: installedEcosystem.sources,
        resources: ecosystemResources,
        pageFetches,
      };
      if (!checks.publishedWebExtensionFetchedContent || !checks.publishedSubagentGuideRuns)
        report.ecosystem.results = results.filter(
          result => result.toolName === "fetch_content" || result.toolName === "subagent"
        );
    }
    const snapshot = await first.client.peer.request(operation("runtime", "snapshot"), {
      binding: "runtime",
    });
    checks.readyAfterNativeTransitions = snapshot.phase === "ready";
    const projections = await Promise.all(
      actors.map(async actor => {
        const history = await actor.client.peer.request(operation("history", "entries"));
        return (
          JSON.stringify(actor.readView.sessionManager.getEntries()) ===
            JSON.stringify(history.entries) &&
          actor.readView.sessionManager.getLeafId() === history.leafId &&
          actor.readView.current.context.epoch === actor.client.peer.sessionContext.epoch
        );
      })
    );
    checks.readOnlyProjectionMatchesNativeHistory = projections.every(Boolean);
    checks.terminalFramesDelivered = actors.every(actor =>
      actor.events.some(message => message.domain === "terminal" && message.method === "frame")
    );
    checks.nativeEventsRetainWorkspace = actors.every(actor =>
      actor.events
        .filter(message => message.domain === "session" && message.method === "event")
        .every(message => message.execution.workspaceId === actor.label)
    );
    if (stress) {
      stage(
        "four native processes: queued inputs, nested tools, reload and terminal resize stress"
      );
      const started = performance.now();
      const initial = await Promise.all(
        actors.map(actor =>
          actor.client.peer.request(operation("runtime", "diagnostics"), { binding: "runtime" })
        )
      );
      const runs = await Promise.all(
        actors.map(async actor => {
          const submitted = new Set();
          for (let batch = 0; batch < 12; batch++) {
            const inputs = Array.from({ length: 12 }, () => randomUUID());
            for (const id of inputs) submitted.add(id);
            await Promise.all(inputs.map(id => ask(actor, "?quick repeated stress input", id)));
            await actor.client.peer.request(operation("session", "wait"), {
              signal: AbortSignal.timeout(30000),
            });
            await ask(actor, "host-nested stress");
            await actor.client.peer.request(
              operation("terminal", "resize", {
                columns: batch % 2 ? 100 : 80,
                rows: batch % 2 ? 36 : 24,
              })
            );
            if (batch % 3 === 2)
              await actor.client.peer.request(operation("resources", "reload"), {
                signal: AbortSignal.timeout(30000),
              });
          }
          await ask(actor, "host-payload stress");
          const history = await actor.client.peer.request(operation("history", "entries"));
          const observed = history.entries
            .filter(
              entry =>
                entry.type === "message" &&
                entry.message.role === "user" &&
                submitted.has(entry.message.inputId)
            )
            .map(entry => entry.message.inputId);
          const queue = await actor.client.peer.request(operation("session", "queue"));
          const large = history.entries.findLast(
            entry =>
              entry.type === "message" &&
              entry.message.role === "toolResult" &&
              entry.message.toolName === "host_echo" &&
              entry.message.details?.payload
          );
          let value = large?.message.details.payload;
          for (let depth = 0; depth < 128 && value; depth++) value = value.nested;
          required(
            observed.length === submitted.size &&
              new Set(observed).size === submitted.size &&
              observed.every(id => submitted.has(id)),
            "排队压力下输入丢失或重复: " + actor.label
          );
          required(
            queue.steering.length === 0 && queue.followUp.length === 0,
            "压力结束后仍有滞留输入: " + actor.label
          );
          required(
            value?.text === "x".repeat(128 * 1024),
            "深层大载荷没有完整往返: " + actor.label
          );
          return {
            label: actor.label,
            submitted: submitted.size,
            observed: observed.length,
            diagnostics: await actor.client.peer.request(operation("runtime", "diagnostics"), {
              binding: "runtime",
            }),
          };
        })
      );
      checks.stressQueuedInputsExactlyOnce = true;
      checks.stressNativeReloadAndNestedHostCalls = true;
      checks.stressDeepLargePayload = true;
      report.stress = {
        actors: actors.length,
        batchesPerActor: 12,
        queuedBatchWidth: 12,
        submittedInputs: runs.reduce((sum, run) => sum + run.submitted, 0),
        elapsedMs: performance.now() - started,
        initial,
        runs,
      };
    }
    if (crash) {
      stage("terminate an active native container and recover its exact session file");
      const original = await first.client.peer.request(operation("runtime", "snapshot"), {
        binding: "runtime",
      });
      const waiting = first.nextHostWait();
      const interrupted = first.client.peer
        .request(operation("session", "prompt", { text: "host-cancel before forced process exit" }))
        .then(
          () => null,
          error => ({ code: error.code, executionState: error.executionState })
        );
      await waiting;
      await first.client.dispose();
      first.terminated = true;
      const failure = await interrupted;
      checks.crashRejectsPendingWithoutClaimingCommit =
        failure?.code === "SESSION_CLOSED" && failure.executionState === "unknown";
      const recovered = await startActor("library-a", { sessionFile: original.sessionFile });
      const current = await recovered.client.peer.request(operation("runtime", "snapshot"), {
        binding: "runtime",
      });
      checks.crashReleasesFileForNewGeneration =
        current.sessionFile === original.sessionFile &&
        current.sessionId === original.sessionId &&
        recovered.client.pid !== first.client.pid;
      const history = await recovered.client.peer.request(operation("history", "entries"));
      checks.crashRecoversDanglingToolCall = history.entries.some(
        entry =>
          entry.type === "message" &&
          entry.message.role === "toolResult" &&
          entry.message.toolName === "host_wait" &&
          entry.message.isError
      );
      await ask(recovered, "counter after process recovery");
      const completed = await recovered.client.peer.request(operation("history", "entries"));
      checks.crashRecoveredSessionRunsAgain = completed.entries.some(
        entry =>
          entry.type === "message" &&
          entry.message.role === "toolResult" &&
          entry.message.toolName === "next_counter" &&
          entry.message.details?.pid === recovered.client.pid
      );
      report.crash = {
        previousPid: first.client.pid,
        recoveredPid: recovered.client.pid,
        sessionId: current.sessionId,
        failure,
      };
      const registeredId = randomUUID();
      const registeredPath = join(root, "library-missing", "sessions", "registered.jsonl");
      const restored = await startActor("library-missing", {
        sessionFile: registeredPath,
        piSessionId: registeredId,
      });
      const restoredState = await restored.client.peer.request(operation("runtime", "snapshot"), {
        binding: "runtime",
      });
      checks.missingRegisteredFileKeepsStableIdentity =
        restoredState.sessionId === registeredId &&
        restoredState.sessionFile === registeredPath &&
        restored.client.peer.sessionContext.sessionId === registeredId;
      await ask(restored, "counter in restored missing session");
      checks.missingRegisteredFileIsWritable = readFileSync(registeredPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line))
        .some(
          entry =>
            entry.type === "message" &&
            entry.message.role === "toolResult" &&
            entry.message.toolName === "next_counter"
        );
    }
    checks.readOnlyProjectionMatchesNativeHistory = (
      await Promise.all(
        actors
          .filter(actor => !actor.terminated)
          .map(async actor => {
            const history = await actor.client.peer.request(operation("history", "entries"));
            return (
              JSON.stringify(actor.readView.sessionManager.getEntries()) ===
                JSON.stringify(history.entries) &&
              actor.readView.sessionManager.getLeafId() === history.leafId
            );
          })
      )
    ).every(Boolean);
    checks.nativeEventsRetainWorkspace = actors.every(actor =>
      actor.events
        .filter(message => message.domain === "session" && message.method === "event")
        .every(message => message.execution.workspaceId === actor.label)
    );
    checks.nativeIdentityMatchesBoundContext = (
      await Promise.all(
        actors
          .filter(actor => !actor.terminated)
          .map(async actor => {
            const state = await actor.client.peer.request(operation("runtime", "snapshot"), {
              binding: "runtime",
            });
            return (
              state.sessionId === actor.client.peer.sessionContext.sessionId &&
              actor.readView.current.sessionId === state.sessionId
            );
          })
      )
    ).every(Boolean);
    checks.noRuntimeFaults = actors.every(
      actor =>
        !actor.events.some(
          message =>
            message.domain === "runtime" &&
            (message.method === "error" || message.method === "failed")
        ) && !/uncaughtException|unhandledRejection/.test(actor.diagnostic())
    );
    report = {
      ...report,
      model: "controlled local OpenAI-compatible HTTP SSE; no external LLM",
      installation: "real local Pi package installation per runtime",
      checks,
      processIds: actors.map(actor => actor.client.pid),
      modelRequests: requests.length,
    };
    if (Object.values(checks).some(value => value !== true))
      throw new Error("独立运行容器检查未全部通过");
  }

  let code = 0;
  try {
    await verify();
  } catch (error) {
    code = 1;
    failures.push(error instanceof Error ? error.message : String(error));
    console.error(error);
    report.diagnostics = await Promise.all(
      actors.map(async actor => ({
        label: actor.label,
        pid: actor.client.pid,
        output: actor.diagnostic(),
        snapshot: actor.terminated
          ? null
          : await actor.client.peer
              .request(operation("runtime", "snapshot"), { binding: "runtime" })
              .catch(error => ({ error: error.message })),
      }))
    );
  } finally {
    for (const actor of actors.reverse()) {
      try {
        if (!actor.terminated)
          await actor.client.peer.request(operation("runtime", "close"), {
            binding: "runtime",
            signal: AbortSignal.timeout(15000),
          });
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        code = 1;
      } finally {
        await actor.client.dispose();
        actor.bindings.dispose();
        actor.hostTools.dispose();
        actor.interactions.dispose();
      }
    }
    checks.runtimeModuleResourcesDisposeExactlyOnce = false;
    if (existsSync(moduleLifecycle)) {
      const lifecycle = readFileSync(moduleLifecycle, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line));
      const stopped = new Set(
        actors.filter(actor => actor.terminated).map(actor => actor.client.pid)
      );
      const configured = lifecycle.filter(
        entry => entry.phase === "configured" && !stopped.has(entry.pid)
      );
      checks.runtimeModuleResourcesDisposeExactlyOnce =
        configured.length > 0 &&
        configured.every(
          entry =>
            lifecycle.filter(
              other => other.phase === "disposed" && other.activationId === entry.activationId
            ).length === 1
        );
    }
    if (!checks.runtimeModuleResourcesDisposeExactlyOnce) {
      failures.push("运行模块没有按激活作用域恰好清理一次");
      code = 1;
    }
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    if (
      dirname(resolve(root)) !== temporaryRoot ||
      !basename(root).startsWith("tau-agent-process-")
    ) {
      code = 1;
      failures.push("Unexpected cleanup path");
    } else rmSync(root, { recursive: true, force: true });
  }
  if (failures.length) code = 1;
  report = {
    ...report,
    status: code === 0 ? "passed" : "failed",
    finishedAt: new Date().toISOString(),
    failures,
  };
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  return { code, report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const electron = Boolean(process.versions.electron);
  if (electron) {
    // Electron must finish loading its entry module before it can become ready.
    void import("electron").then(async ({ app }) => {
      try {
        app.exit(
          (
            await verifyAgentRuntimeProcesses({
              mode: "electron",
              stress: process.argv.includes("--stress"),
              ecosystem: process.argv.includes("--ecosystem"),
              crash: process.argv.includes("--crash"),
            })
          ).code
        );
      } catch (error) {
        console.error(error);
        app.exit(1);
      }
    });
  } else {
    process.exit(
      (
        await verifyAgentRuntimeProcesses({
          mode: "node",
          stress: process.argv.includes("--stress"),
          ecosystem: process.argv.includes("--ecosystem"),
          crash: process.argv.includes("--crash"),
        })
      ).code
    );
  }
}
