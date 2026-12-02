const path = require("node:path");
const { writeFileSync, appendFileSync } = require("node:fs");
writeFileSync(
  path.join(__dirname, "startup.json"),
  JSON.stringify({ argv: process.argv, electron: process.versions.electron })
);
const { app, BrowserWindow, ipcMain } = require("electron");
const url = process.env.TAU_PROJECT_TREE_URL;
const rawSize = process.env.TAU_PROJECT_TREE_SIZE;
const profile = process.env.TAU_PROJECT_TREE_PROFILE;
const size = Number(rawSize);
if (!url?.startsWith("http://127.0.0.1:") || !Number.isInteger(size) || size < 3 || !profile)
  throw new Error("无效的隔离基准参数");
writeFileSync(
  path.join(profile, "startup.json"),
  JSON.stringify({ argv: process.argv, electron: process.versions.electron })
);
app.setPath("userData", profile);
let completed = false;
function finish(status, result) {
  if (completed) return;
  completed = true;
  writeFileSync(path.join(profile, "result.json"), JSON.stringify({ status, result }));
  setImmediate(() => app.exit(status === "complete" ? 0 : 1));
}
process.on("uncaughtException", error =>
  finish("failed", { message: error.message, stack: error.stack })
);
process.on("unhandledRejection", error =>
  finish("failed", { message: String(error), stack: error?.stack })
);
ipcMain.handle("bench:complete", (_event, result) => finish("complete", result));
ipcMain.handle("bench:failed", (_event, error) => finish("failed", error));
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
const ids = Array.from({ length: size }, (_, index) => index + 1);
const project = {
  id: 7,
  title: "导入目录",
  children: [1],
  createTime: 1,
  updateTime: 1,
  desc: [],
  archived: false,
  pinned: false,
};
const items = new Map(
  ids.map(id => [
    id,
    {
      id,
      title: `文档 ${id}`,
      createTime: 1,
      updateTime: 1,
      contentId: id,
      content: [
        {
          type: "paragraph",
          children: [{ type: "formatted", text: `${id}: ${"word ".repeat(1000)}` }],
        },
      ],
      count: 1000,
      children: id === 1 ? ids.slice(1) : [],
      parents: id === 1 ? [] : [1],
      projects: [7],
      refType: "",
      refId: 0,
      projectItemType: "document",
      whiteboardContentId: 0,
      tags: [],
    },
  ])
);
const metadata = [...items.values()].map(({ content, count, ...item }) => item);
const stats = { metadataCalls: 0, bulkCalls: 0, singleCalls: 0, bodyRows: 0, jsonBodyBytes: 0 };
ipcMain.handle("bench:project", () => project);
ipcMain.handle("bench:stats", () => ({ ...stats }));
ipcMain.handle("workspace-preferences:get", () => ({ disabledFeatures: [], onboarding: "done" }));
ipcMain.handle("project:tree", () => {
  stats.metadataCalls++;
  return metadata;
});
ipcMain.handle("get-project-item", (_event, id) => {
  stats.singleCalls++;
  return items.get(id) ?? null;
});
ipcMain.handle("get-project-items-by-ids", (_event, wanted) => {
  const result = wanted.flatMap(id => items.get(id) ?? []);
  stats.bulkCalls++;
  stats.bodyRows += result.length;
  stats.jsonBodyBytes += Buffer.byteLength(JSON.stringify(result));
  return result;
});
app.on("window-all-closed", () => app.quit());
app
  .whenReady()
  .then(() => {
    const window = new BrowserWindow({
      show: false,
      width: 1000,
      height: 800,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        offscreen: true,
        preload: path.join(__dirname, "preload.cjs"),
      },
    });
    window.webContents.setFrameRate(60);
    window.webContents.on("paint", () => {});
    window.webContents.on("console-message", details =>
      appendFileSync(path.join(profile, "renderer.log"), `${details.level}: ${details.message}\n`)
    );
    window.webContents.on("did-finish-load", () => {
      void window.webContents
        .executeJavaScript(
          "JSON.stringify({ready:document.readyState,bridge:Boolean(window.electron),benchmark:Boolean(window.projectTreeBenchmark),body:document.body.innerHTML.slice(0,1000)})"
        )
        .then(value => writeFileSync(path.join(profile, "loaded.json"), value));
    });
    window.webContents.on("render-process-gone", (_event, details) => finish("failed", details));
    return window.loadURL(url);
  })
  .catch(error => finish("failed", { message: error.message, stack: error.stack }));
