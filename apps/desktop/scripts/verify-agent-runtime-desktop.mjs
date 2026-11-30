import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyDesktopBrowser } from "./verify-agent-browser-desktop.mjs";

const desktop = resolve(import.meta.dirname, "..");
const report = {
  runId: randomUUID(),
  startedAt: new Date().toISOString(),
  status: "running",
  checks: {},
  errors: [],
  fullApplicationIntegration: true,
  moduleReadinessFixture: false,
  externalModel: true,
};
const reportRoot = join(desktop, "output/agent-runtime-desktop");
const output = join(reportRoot, report.runId);
mkdirSync(output, { recursive: true });
const save = () => {
  const serialized = JSON.stringify(report, null, 2);
  writeFileSync(join(output, "report.json"), serialized);
  writeFileSync(join(reportRoot, "report.json"), serialized);
};
const available = await new Promise(resolve => {
  const socket = createServer();
  socket.once("error", error =>
    resolve(error.code === "EADDRINUSE" ? false : Promise.reject(error))
  );
  socket.listen(24678, "127.0.0.1", () => socket.close(() => resolve(true)));
});
if (!available) {
  report.status = "blocked";
  report.errors.push({
    code: "DESKTOP_PORT_OCCUPIED",
    message:
      "The production desktop server requires port 24678. The running Tau instance must exit normally before this isolated verification can start.",
  });
  save();
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}
const require = createRequire(join(desktop, "package.json"));
const { _electron, expect } = require("@playwright/test");
const settings = JSON.parse(
  readFileSync(join(process.env.HOME || homedir(), ".editor/setting.json"), "utf8")
);
const provider = settings.llmProviders?.find(
  value => value.apiKey && value.models?.some(model => model.id === "deepseek-flash")
);
assert(provider, "A configured external model is required");
const secret = provider.apiKey;
const redact = value => String(value).replaceAll(secret, "[redacted]");
const profile = mkdtempSync(join(tmpdir(), "tau-agent-real-desktop-"));
const appDir = join(profile, ".editor");
mkdirSync(appDir);
mkdirSync(join(profile, "electron"));
const modelRef = { providerId: provider.id, modelId: "deepseek-flash" };
writeFileSync(
  join(appDir, "setting.json"),
  JSON.stringify({
    language: "en-US",
    database: { active: "data.db", databases: [{ name: "data.db", version: 1 }] },
    llmProviders: [provider],
    llmUsageSettings: { chat: modelRef, titleSummary: modelRef },
    agentPermission: { mode: "bypass" },
  }),
  { mode: 0o600 }
);
mkdirSync(join(appDir, "pi"));
writeFileSync(
  join(appDir, "pi/web-search.json"),
  JSON.stringify({ ssrf: { allowRanges: ["198.18.0.0/15"] } })
);
const env = {
  ...process.env,
  HOME: profile,
  USERPROFILE: profile,
  TAU_DESKTOP_VERIFICATION_PROFILE: profile,
};
env.NODE_OPTIONS = [env.NODE_OPTIONS, "--trace-warnings"].filter(Boolean).join(" ");
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
let application;
let mainPage;
let processDiagnostics = "";
try {
  report.stage = "install-real-plugin";
  save();
  const code = await new Promise((resolve, reject) => {
    const child = spawn(
      require("electron"),
      [join(desktop, "scripts/prepare-agent-runtime-desktop-electron.mjs")],
      { cwd: desktop, env, stdio: "pipe", windowsHide: true }
    );
    let diagnostics = "";
    child.stdout.on("data", data => {
      diagnostics += redact(data);
    });
    child.stderr.on("data", data => {
      diagnostics += redact(data);
    });
    child.once("error", reject);
    child.once("exit", code => {
      writeFileSync(join(output, "install.log"), diagnostics);
      resolve(code);
    });
  });
  assert.equal(code, 0);
  report.checks.actualZipInstalledBeforeNormalDesktopBoot = true;
  report.stage = "normal-production-main-preload-renderer";
  save();
  application = await _electron.launch({
    executablePath: require("electron"),
    args: [
      desktop,
      "--trace-warnings",
      "--window-type=main",
      `--user-data-dir=${join(profile, "electron")}`,
    ],
    cwd: desktop,
    env,
    timeout: 120000,
  });
  for (const stream of [application.process().stdout, application.process().stderr])
    stream?.on("data", data => {
      processDiagnostics += redact(data);
    });
  assert.equal(
    await application.evaluate(({ app }) => app.getPath("userData")),
    join(profile, "electron")
  );
  report.processEnvironment = await application.evaluate(() => ({
    pathKeys: Object.keys(process.env).filter(key => key.toLowerCase() === "path"),
    pathLength: (process.env.PATH ?? process.env.Path ?? "").length,
  }));
  await application.firstWindow();
  await expect
    .poll(
      async () => {
        for (const candidate of application.windows()) {
          const role = await candidate
            .evaluate(() => window.electron?.windowRole)
            .catch(() => undefined);
          if (role === "main") {
            mainPage = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 120000, message: "The production main window must expose its preload bridge" }
    )
    .toBe(true);
  const page = mainPage;
  page.on("pageerror", error => report.errors.push({ renderer: redact(error.message) }));
  await page.waitForFunction(() => typeof window.electron?.invoke === "function", null, {
    timeout: 120000,
  });
  const init = await page.evaluate(() =>
    window.electron.invoke("module-init:init-module", "database")
  );
  assert.equal(init.success, true, JSON.stringify(init));
  await page.evaluate(async () => {
    const connection = await window.electron.invoke(
      "create-or-connect-database",
      "data.db",
      false,
      "normal"
    );
    await window.electron.invoke(
      "workspace-preferences:save",
      { onboarding: "done" },
      { toolDatabaseName: connection.databaseName, toolDatabaseConnection: connection.connectionId }
    );
  });
  await page.reload();
  await page.getByRole("navigation").waitFor({ timeout: 120000 });
  report.checks.realDatabaseModuleAndProductionShellInitializeWithoutReadinessFixtures = true;
  report.windowListeners = await application.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map(contents => ({
      id: contents.id,
      destroyed: contents.listenerCount("destroyed"),
      gone: contents.listenerCount("render-process-gone"),
    }))
  );
  if (process.argv.includes("--listener-check")) {
    report.windowListenerReloads = [];
    for (let index = 0; index < 3; index++) {
      await page.reload();
      await page.getByRole("navigation").waitFor({ timeout: 120000 });
      report.windowListenerReloads.push(
        await application.evaluate(({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter(contents => contents.getType() === "window")
            .map(contents => ({
              destroyed: contents.listenerCount("destroyed"),
              gone: contents.listenerCount("render-process-gone"),
              sources: contents
                .listeners("render-process-gone")
                .map(listener => listener.toString().slice(0, 180)),
            }))
        )
      );
    }
    assert.deepEqual(
      report.windowListenerReloads.at(-1),
      report.windowListenerReloads[0],
      "Window listeners accumulated across normal renderer reloads"
    );
    report.checks.agentWindowObserversDoNotAccumulateAcrossReloads = true;
  }
  await page.keyboard.press("Escape");
  await page.bringToFront();
  const window = await application.browserWindow(page);
  await window.evaluate(window => {
    window.show();
    window.focus();
  });
  await page.locator("body").click({ position: { x: 20, y: 60 } });
  await page.evaluate(async () => {
    const result = await window.electron.invoke("module-init:init-module", "plugin-backend");
    if (!result.success) throw new Error(result.error);
    const snapshot = await window.electron.invoke("plugin-backend:snapshot", "tau.pi-extensions");
    await window.electron.invoke(
      "plugin-backend:grant",
      "tau.pi-extensions",
      snapshot.digest,
      "always"
    );
  });
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog");
  await palette.locator("input").fill("Pi extensions");
  await palette.getByRole("option").filter({ hasText: "Pi extensions" }).first().click();
  await page.getByLabel("Package source", { exact: true }).fill("npm:pi-web-access@0.48.0");
  report.stage = "install-package-from-real-page";
  save();
  await page.getByRole("button", { name: "Install", exact: true }).click();
  const packagePage = page
    .locator("section")
    .filter({ has: page.getByLabel("Package source", { exact: true }) });
  await Promise.race([
    page.getByText("pi-web-access", { exact: true }).waitFor({ timeout: 240000 }),
    packagePage
      .getByRole("alert")
      .waitFor({ timeout: 240000 })
      .then(async () => {
        throw new Error(await packagePage.getByRole("alert").innerText());
      }),
  ]);
  report.checks.realPluginPageInstallsPublishedPackageThroughProductBackend = true;
  if (process.argv.includes("--terminal")) {
    const local = join(profile, "native-ui-package");
    mkdirSync(local);
    writeFileSync(
      join(local, "package.json"),
      JSON.stringify({
        name: "pi-desktop-native-ui",
        version: "1.0.0",
        type: "module",
        pi: { extensions: ["./index.js"] },
      })
    );
    writeFileSync(
      join(local, "index.js"),
      `export default pi => { pi.on('session_start', async (_event, ctx) => { ctx.ui.setFooter(() => ({ render: () => ['DESKTOP NATIVE FOOTER'], invalidate() {} })); const choice = await ctx.ui.select('DESKTOP NATIVE SELECT', ['Continue', 'Cancel']); pi.appendEntry('desktop-native-ui', { choice }); }); };`
    );
    await page.getByLabel("Package source", { exact: true }).fill(local);
    await page.getByRole("button", { name: "Install", exact: true }).click();
    await page.getByText("pi-desktop-native-ui", { exact: true }).waitFor({ timeout: 120000 });
  }
  report.stage = "real-chat-native-extension-and-external-model";
  save();
  const chat = page
    .getByRole("navigation")
    .getByRole("button", { name: /chat|conversation/i })
    .first();
  await chat.click();
  const composer = page.locator('[contenteditable="true"]').last();
  await composer.fill(
    "Use fetch_content to read https://www.iana.org/help/example-domains and reply with the page title. Do not use other tools."
  );
  await composer.press("Enter");
  if (process.argv.includes("--terminal")) {
    report.stage = "normal-shell-native-terminal-input";
    save();
    const terminal = page.getByRole("region", { name: "Pi terminal", exact: true });
    await terminal.waitFor({ timeout: 120000 });
    await terminal.locator(".xterm-helper-textarea").press("Enter");
    await terminal.waitFor({ state: "hidden", timeout: 120000 });
    report.checks.normalShellAutomaticallyOpensNativeUiAndAcceptsKeyboard = true;
  }
  const sessionsDir = join(appDir, "sessions/data");
  let transcript;
  const until = Date.now() + 180000;
  while (Date.now() < until) {
    try {
      for (const name of readdirSync(sessionsDir).filter(name => name.endsWith(".jsonl"))) {
        const raw = readFileSync(join(sessionsDir, name), "utf8");
        const entries = raw
          .trim()
          .split("\n")
          .map(line => JSON.parse(line));
        writeFileSync(join(output, "session.jsonl"), redact(raw));
        if (
          entries.some(
            entry =>
              entry.message?.role === "toolResult" &&
              entry.message.toolName === "fetch_content" &&
              !entry.message.isError
          ) &&
          entries.some(
            entry =>
              entry.message?.role === "assistant" &&
              entry.message.content?.some(
                block => block.type === "text" && /iana|example domains/i.test(block.text)
              )
          )
        )
          transcript = raw;
        const last = entries.at(-1)?.message;
        if (!transcript && last?.role === "assistant" && last.stopReason === "stop")
          throw new Error(
            "The native extension run finished without a successful fetch_content result; see session.jsonl"
          );
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (transcript) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(
    transcript,
    "The normal desktop chat did not save a successful original extension tool result and external model answer"
  );
  writeFileSync(join(output, "session.jsonl"), redact(transcript));
  if (process.argv.includes("--terminal")) {
    assert(
      transcript
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse)
        .some(
          entry =>
            entry.type === "custom" &&
            entry.customType === "desktop-native-ui" &&
            entry.data.choice === "Continue"
        )
    );
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: /Open Pi terminal/ }).click();
    const terminal = page.getByRole("region", { name: "Pi terminal", exact: true });
    await terminal
      .locator(".xterm-rows")
      .getByText("DESKTOP NATIVE FOOTER", { exact: false })
      .waitFor({ timeout: 30000 });
    report.checks.normalShellLateTerminalAttachmentRedrawsOriginalFooter = true;
    await terminal.getByRole("button", { name: "Collapse", exact: true }).click();
    await terminal.waitFor({ state: "hidden", timeout: 30000 });
  }
  report.checks.realChatAutomaticallyAssemblesExtensionAndPersistsExternalModelToolResult = true;
  if (process.argv.includes("--browser")) {
    report.stage = "real-browser-websocket-and-desktop-tools";
    save();
    report.browser = await verifyDesktopBrowser(page, desktop, output, modelRef);
    report.checks.realBrowserProtocolExecutesPageAndDesktopTools = true;
  }
  assert.deepEqual(report.errors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.errors.push({ message: redact(error.message), stack: redact(error.stack) });
  if (mainPage && !mainPage.isClosed())
    writeFileSync(
      join(output, "last-dom.txt"),
      redact(
        await mainPage
          .locator("body")
          .innerText()
          .catch(() => "Renderer unavailable")
      )
    );
} finally {
  if (application) {
    try {
      const exited = new Promise(resolve => application.process().once("exit", resolve));
      await application.evaluate(({ app }) => {
        app.quit();
      });
      await Promise.race([
        exited,
        new Promise((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Normal desktop quit did not finish")),
            30000
          );
          timer.unref();
        }),
      ]);
    } catch (error) {
      report.errors.push({ cleanup: redact(error.message) });
    } finally {
      await application.close().catch(() => {});
    }
  }
  writeFileSync(join(output, "main-process.log"), processDiagnostics);
  const logs = join(appDir, "logs");
  try {
    for (const name of readdirSync(logs).filter(name => name.endsWith(".log")))
      writeFileSync(join(output, name), redact(readFileSync(join(logs, name), "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") report.errors.push({ cleanupLogs: redact(error.message) });
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  report.privateProfileRemovedAfterExit = true;
  report.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify(report, null, 2));
}
if (report.status !== "passed" || report.errors.length) process.exitCode = 1;
