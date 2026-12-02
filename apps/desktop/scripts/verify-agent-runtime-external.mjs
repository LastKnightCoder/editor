import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const settingsFile = join(process.env.HOME || homedir(), ".editor/setting.json");
const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
const provider = settings.llmProviders?.find(
  item =>
    typeof item.apiKey === "string" &&
    item.apiKey.trim() &&
    item.models?.some(model => model.id === "deepseek-flash")
);
assert(
  provider,
  "A configured deepseek-flash provider is required; no credentials are copied into the repository"
);
const model = provider.models.find(model => model.id === "deepseek-flash");
assert(model);
const secret = provider.apiKey;
const redact = text =>
  String(text)
    .replaceAll(secret, "[redacted]")
    .replace(/https?:\/\/[^\s"'<>]+/g, "[url]");
const output = join(desktop, "output/agent-runtime-external");
mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "tau-agent-external-"));
const cwd = join(profile, "workspace");
mkdirSync(cwd);
mkdirSync(join(profile, "pi"));
writeFileSync(
  join(profile, "pi/web-search.json"),
  JSON.stringify({ ssrf: { allowRanges: ["198.18.0.0/15"] } })
);
const report = {
  runId: randomUUID(),
  startedAt: new Date().toISOString(),
  status: "running",
  model: model.id,
  configuredProvider: true,
  externalEndpoint: !["localhost", "127.0.0.1", "::1", "[::1]"].includes(
    new URL(provider.baseUrl).hostname
  ),
  fullApplicationIntegration: false,
  checks: {},
  errors: [],
};
let session;
const deadline = new AbortController();
const timer = setTimeout(
  () => deadline.abort(new Error("External verification observation timed out")),
  180000
);
const save = () =>
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
try {
  save();
  await buildAgentRuntimeVerification(desktop);
  const bundles = join(desktop, "output/agent-runtime-process");
  const { RemotePiSession } = await import(pathToFileURL(join(bundles, "session.mjs")).href);
  const { nodeAgentProcess } = await import(pathToFileURL(join(bundles, "node.mjs")).href);
  const { PiSessionAccess } = await import(pathToFileURL(join(bundles, "access.mjs")).href);
  const installed = JSON.parse(
    readFileSync(join(desktop, "output/pi-ecosystem/installation.json"), "utf8")
  );
  const web = installed.packages.find(item => item.source === "npm:pi-web-access@0.48.0");
  assert(web);
  const manifest = JSON.parse(readFileSync(join(web.installedPath, "package.json"), "utf8"));
  const extensionPaths = manifest.pi.extensions.map(entry => join(web.installedPath, entry));
  assert(extensionPaths.length && extensionPaths.every(existsSync));
  const faults = [];
  await RemotePiSession.create({
    id: randomUUID(),
    workspaceId: "external-verification",
    cwd,
    agentDir: join(profile, "pi"),
    access: new PiSessionAccess(),
    tools: [],
    authorize: async () => undefined,
    systemPrompt: () =>
      "This is an isolated compatibility verification. Use only fetch_content to read the public page requested by the user. Do not inspect local files.",
    resolveWorkspace: (_target, previous) => previous,
    signal: deadline.signal,
    onAllocated: value => {
      session = value;
    },
    onError: error => faults.push({ code: error.code, message: redact(error.message) }),
    process: () => {
      const child = fork(join(bundles, "worker.mjs"), [], {
        cwd,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        serialization: "advanced",
        windowsHide: true,
        env: { ...process.env, HOME: profile, USERPROFILE: profile },
      });
      child.stdout?.on("data", () => {});
      child.stderr?.on("data", () => {});
      return nodeAgentProcess(child);
    },
    initialization: {
      providers: [{ ...provider, models: [{ ...model, maxTokens: 256 }] }],
      modelRef: { providerId: provider.id, modelId: model.id },
      authPath: join(profile, "auth.json"),
      modelsPath: join(profile, "models.json"),
      sessionDir: join(profile, "sessions"),
      piSessionId: randomUUID(),
      initialMessages: [],
      resources: { extensions: extensionPaths, skills: [], prompts: [], themes: [] },
      desktop: { bridgedNames: [], hostToolsOnly: false, dynamicPrompt: true, retryMaxRetries: 0 },
    },
  });
  assert(session);
  await session.setActiveTools(["fetch_content"]);
  await session.prompt(
    "Use fetch_content to read https://example.com and then reply with only the page title. Do not use any other tool.",
    {
      inputId: randomUUID(),
      signal: deadline.signal,
    }
  );
  assert(session.sessionFile);
  const raw = readFileSync(session.sessionFile, "utf8");
  writeFileSync(join(output, "session.jsonl"), redact(raw));
  const entries = raw
    .split("\n")
    .filter(Boolean)
    .map(line => JSON.parse(line));
  const fetched = entries.find(
    entry =>
      entry.type === "message" &&
      entry.message?.role === "toolResult" &&
      entry.message.toolName === "fetch_content" &&
      !entry.message.isError
  );
  assert(
    fetched,
    "The configured model did not complete the original published fetch_content tool"
  );
  const assistants = entries
    .filter(entry => entry.type === "message" && entry.message?.role === "assistant")
    .map(entry => entry.message);
  assert(
    assistants.some(message =>
      message.content?.some(block => block.type === "text" && /example domain/i.test(block.text))
    ),
    "The configured model did not return the actual public page title"
  );
  assert(
    assistants.some(message => Number(message.usage?.output) > 0),
    "No completed model usage was recorded"
  );
  assert.deepEqual(faults, []);
  writeFileSync(join(output, "session.jsonl"), redact(raw));
  report.checks.configuredModelRunsInRealNativeWorker = true;
  report.checks.originalPublishedExtensionToolExecutes = true;
  report.checks.modelReadsToolResultAndReturnsPublicPageTitle = true;
  report.checks.nativeHistoryAndUsagePersist = true;
  report.assistantMessages = assistants.length;
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.errors.push({ name: error.name, code: error.code, message: redact(error.message) });
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  try {
    await session?.dispose();
  } catch (error) {
    report.errors.push({ message: redact(error.message) });
    process.exitCode = 1;
  }
  if (!session || session.hasExited) {
    if (dirname(resolve(profile)) !== resolve(tmpdir())) {
      report.status = "failed";
      report.errors.push({ message: "External verification cleanup escaped its profile" });
      process.exitCode = 1;
    } else {
      rmSync(profile, { recursive: true, force: true });
      report.privateProfileRemovedAfterExit = true;
    }
  }
  report.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify(report, null, 2));
}
