import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const sourcePath = process.argv.find(arg => arg.startsWith("--source="))?.slice(9);
assert(sourcePath, "Pass --source=<billion-context report.json> with shared isolation evidence");
const source = JSON.parse(readFileSync(resolve(sourcePath), "utf8"));
const settings = JSON.parse(readFileSync(join(homedir(), ".editor/setting.json"), "utf8"));
const provider = settings.llmProviders.find(
  p => p.apiKey?.trim() && p.models?.some(m => m.id === "deepseek-flash")
);
const redact = value =>
  settings.llmProviders
    .map(p => p.apiKey)
    .filter(Boolean)
    .reduce((s, key) => s.replaceAll(key, "[redacted]"), String(value));
const scenario = source.scenarios.find(
  s => s.name === "two-concurrent-containers-context-isolation"
);
const target = scenario.evidence.sessions[1];
const record = source.sessions.find(s => s.sessionId === target.sessionId);
const temp = mkdtempSync(join(tmpdir(), "tau-bili-native-"));
const output = join(source.output, "native-control");
mkdirSync(output, { recursive: true });
Object.assign(process.env, {
  HOME: source.profile,
  USERPROFILE: source.profile,
  XDG_CONFIG_HOME: join(source.profile, ".config"),
  XDG_DATA_HOME: join(scenario.evidence.sharedDataDirectory, "data"),
  XDG_STATE_HOME: join(scenario.evidence.sharedDataDirectory, "state"),
  XDG_CACHE_HOME: join(scenario.evidence.sharedDataDirectory, "cache"),
  ACP_AUTO_UPDATE: "0",
});
const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, ModelRuntime } =
  await import("@earendil-works/pi-coding-agent");
const snapshot = JSON.parse(
  readFileSync(join(source.packages[0].reference.root, "snapshot.json"), "utf8")
);
const transcript = join(source.output, target.transcript);
const sessionFile = join(temp, "session.jsonl");
copyFileSync(transcript, sessionFile);
const runtime = await ModelRuntime.create({
  authPath: join(temp, "auth.json"),
  modelsPath: null,
  allowModelNetwork: false,
});
runtime.registerProvider(provider.id, {
  api: "openai-completions",
  baseUrl: provider.baseUrl,
  models: [
    {
      id: "deepseek-flash",
      name: "Deepseek Flash",
      reasoning: true,
      input: ["text"],
      contextWindow: 1000000,
      maxTokens: 1600,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  ],
});
await runtime.setRuntimeApiKey(provider.id, provider.apiKey);
const loader = new DefaultResourceLoader({
  cwd: record.cwd,
  agentDir: temp,
  noContextFiles: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  additionalExtensionPaths: snapshot.resources.extensions,
});
await loader.reload();
assert.equal(loader.getExtensions().errors.length, 0, "Original package failed native loading");
let session;
const report = {
  mode: "direct installed Pi createAgentSession; same project Pi patches; no Tau runtime or adapter",
  sourceRunId: source.runId,
  sessionId: target.sessionId,
  temporaryRoot: temp,
  startedAt: new Date().toISOString(),
  status: "running",
};
try {
  ({ session } = await createAgentSession({
    cwd: record.cwd,
    agentDir: temp,
    modelRuntime: runtime,
    model: runtime.getModel(provider.id, "deepseek-flash"),
    resourceLoader: loader,
    sessionManager: SessionManager.open(sessionFile, dirname(sessionFile), record.cwd),
    settingsManager: SettingsManager.inMemory({ quietStartup: true }),
  }));
  session.setActiveToolsByName(["search_context", "acp_status"]);
  const log = join(scenario.evidence.sharedDataDirectory, "state/billion-context/bili.log");
  const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
  for (let i = 0; i < 2; i++)
    await session.prompt(
      'Call acp_status once with scope "compressed", then stop. Do not modify anything.'
    );
  const messages = session.sessionManager
    .getEntries()
    .filter(e => e.message?.role === "toolResult")
    .slice(-2);
  assert(messages.some(e => e.message.toolName === "acp_status" && !e.message.isError));
  const lines = readFileSync(log, "utf8").slice(before);
  writeFileSync(join(output, "bili.log"), redact(lines));
  writeFileSync(join(output, "session.jsonl"), redact(readFileSync(sessionFile, "utf8")));
  Object.assign(report, {
    status: "passed",
    carrierDriftWarnings: lines.split("\n").filter(l => l.includes("carrier-drift")).length,
    toolResults: messages,
  });
} catch (error) {
  Object.assign(report, { status: "failed", error: redact(error.stack ?? error.message) });
} finally {
  session?.dispose();
  await runtime.settleCredentialWrites();
  for (const name of ["auth.json", "models.json"]) {
    const file = join(temp, name);
    if (existsSync(file)) unlinkSync(file);
  }
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(output, "report.json"), redact(JSON.stringify(report, null, 2)));
  console.log(
    JSON.stringify({
      status: report.status,
      carrierDriftWarnings: report.carrierDriftWarnings,
      error: report.error,
    })
  );
  process.exit(report.status === "passed" ? 0 : 1);
}
