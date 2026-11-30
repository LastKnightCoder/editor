import { isAppQuitting, setAppQuitting } from "./app-quit-state";
import {
  forcePendingDocumentExit,
  prepareDocumentExit,
  registerDocumentExitIpc,
} from "./modules/document-exit";
import { app, BrowserWindow, globalShortcut, ipcMain } from "electron";
import log from "electron-log";
import { shutdownLocalContent } from "./modules/content-runtime/composition";
import collaborationModule from "./modules/collaboration";
import mcpModule from "./modules/mcp";
import { pluginBackends, setPluginBackendsPaused } from "./modules/plugin-backend";
import { isContentRuntimeWindow } from "./windows/create-window";
import { disposePluginWindows } from "./windows/plugin-window-ipc";
import { contentExecutor } from "./services/content-execution";
import { markSessionEnded } from "./modules/logger";
import { insightCandidateScheduler } from "./modules/topic-insights-candidate-client";
import { prepareDurableDocuments } from "./modules/durable-document-lifecycle";
import { arePluginBackendsPaused } from "./modules/plugin-backend";
import PiSessionHost from "./modules/pi-session-host";

// 主进程广播该事件后，渲染进程完成收尾（自动同步等）并通过 app:quitting-ready 回执
const QUITTING_CHANNEL = "app:quitting";
const READY_CHANNEL = "app:quitting-ready";
// 单窗口等待渲染进程收尾的最长时间，超时后继续退出（尽力保存）
const WINDOW_READY_TIMEOUT_MS = 8000;
// 文档确认保存后，收尾和安装交接各自的等待上限
const FORCE_EXIT_TIMEOUT_MS = 15000;

let nativeQuitAllowed = false;
let quitTask: Promise<void> | undefined;
let controllerDeps: QuitControllerDeps | undefined;
const windowReadyResolvers = new Map<number, (error?: string) => void>();

interface QuitControllerDeps {
  getTrayManager: () => { destroyTray: () => void } | undefined;
}

/**
 * 受控退出：接管 before-quit，避免 Electron 自动关窗被 close 拦截器
 * （协作文档 flush、自动同步 beforeunload）中止后应用残留（macOS 需退出两次）。
 */
export function setupQuitController(deps: QuitControllerDeps): void {
  controllerDeps = deps;
  registerDocumentExitIpc();
  ipcMain.handle(READY_CHANNEL, (event, error?: string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window)
      windowReadyResolvers.get(window.id)?.(typeof error === "string" ? error : undefined);
  });

  app.on("before-quit", event => {
    if (nativeQuitAllowed) return;
    event.preventDefault();
    void requestAppQuit().catch(() => undefined);
  });
}

/** 更新安装也从保存屏障进入，不能让安装器先关闭业务窗口。 */
export function requestAppQuit(installUpdate?: () => void): Promise<void> {
  if (quitTask) {
    if (!installUpdate) forcePendingDocumentExit();
    return quitTask;
  }
  if (!controllerDeps) return Promise.reject(new Error("退出控制器尚未初始化"));
  setAppQuitting(true);
  log.info(installUpdate ? "请求更新退出，等待文档确认保存" : "请求退出，等待文档确认保存");
  quitTask = runControlledQuit(controllerDeps, installUpdate).finally(() => {
    if (!isAppQuitting()) quitTask = undefined;
  });
  return quitTask;
}

/** 迁移交接没有强制放行路径；任何保存、关停或交接写盘失败都恢复当前应用。 */
export function requestAppMaintenanceRestart(
  arm: () => Promise<void>,
  quiesce: () => Promise<() => void>
): Promise<void> {
  if (quitTask) return Promise.reject(new Error("应用正在退出或准备迁移，请稍后重试"));
  if (!controllerDeps) return Promise.reject(new Error("退出控制器尚未初始化"));
  setAppQuitting(true);
  const task = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("等待资料保存超时，迁移未交接")),
      FORCE_EXIT_TIMEOUT_MS
    );
    let drain: Awaited<ReturnType<typeof prepareDurableDocuments>> | undefined;
    let resumeInsights: (() => void) | undefined;
    let resumeWork: (() => void) | undefined;
    const pluginsWerePaused = arePluginBackendsPaused();
    try {
      drain = await prepareDurableDocuments({
        reason: "quit",
        replace: true,
        signal: controller.signal,
      });
      const windows = BrowserWindow.getAllWindows().filter(
        win => !win.isDestroyed() && !win.webContents.isDestroyed() && !isContentRuntimeWindow(win)
      );
      const ready = windows.map(win => waitForWindowReady(win, true));
      const completion = Promise.all(ready);
      for (const win of windows) {
        try {
          win.webContents.send(QUITTING_CHANNEL);
        } catch {
          windowReadyResolvers.get(win.id)?.("窗口无法确认保存，迁移未交接");
        }
      }
      await completion;
      controller.signal.throwIfAborted();
      clearTimeout(timer);
      resumeInsights = await insightCandidateScheduler.pause();
      await setPluginBackendsPaused(true);
      controller.signal.throwIfAborted();
      resumeWork = await quiesce();
      controller.signal.throwIfAborted();
      await arm();
      // 武装后不再等待业务回调；下一进程在任何资料库服务打开前接手。
      app.relaunch();
      drain.commit();
      nativeQuitAllowed = true;
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.destroy();
      app.exit(0);
    } catch (error) {
      drain?.rollback();
      resumeWork?.();
      resumeInsights?.();
      if (!pluginsWerePaused)
        await setPluginBackendsPaused(false).catch(resumeError =>
          log.error("恢复插件后台失败", resumeError)
        );
      setAppQuitting(false);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  })();
  quitTask = task.finally(() => {
    if (!isAppQuitting()) quitTask = undefined;
  });
  return quitTask;
}

async function runControlledQuit(
  deps: QuitControllerDeps,
  installUpdate?: () => void
): Promise<void> {
  let saved: "saved" | "forced";
  try {
    saved = await prepareDocumentExit({ reason: "quit" }, !installUpdate);
  } catch (error) {
    setAppQuitting(false);
    log.error("文档尚未确认保存，保留窗口并取消退出:", error);
    throw error;
  }
  disposePluginWindows();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(forceExitTimer);
    if (saved === "saved") markSessionEnded();
    for (const cleanup of [() => pluginBackends.forceDispose(), () => contentExecutor.dispose()]) {
      try {
        cleanup();
      } catch (error) {
        log.warn("退出时释放后台资源失败:", error);
      }
    }
    // destroy 绕过隐藏窗口和 beforeunload 的关闭拦截。
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch (error) {
        log.warn("退出时销毁窗口失败:", error);
      }
    }
    if (!installUpdate) {
      app.exit(0);
      return;
    }
    nativeQuitAllowed = true;
    const installExitTimer = setTimeout(() => {
      log.warn("更新安装已交接，原生退出超时，结束旧进程");
      app.exit(0);
    }, FORCE_EXIT_TIMEOUT_MS);
    installExitTimer.unref?.();
    app.once("quit", () => clearTimeout(installExitTimer));
    try {
      log.info("受控退出收尾完成，交接更新安装器");
      installUpdate();
    } catch (error) {
      clearTimeout(installExitTimer);
      log.error("更新安装器启动失败:", error);
      app.exit(1);
    }
  };
  const forceExitTimer = setTimeout(() => {
    log.warn("退出收尾超时，执行最终退出动作");
    finish();
  }, FORCE_EXIT_TIMEOUT_MS);

  try {
    const windows = BrowserWindow.getAllWindows().filter(
      win => !win.isDestroyed() && !win.webContents.isDestroyed() && !isContentRuntimeWindow(win)
    );
    log.info(`受控退出开始，等待 ${windows.length} 个窗口收尾`);
    const ready = windows.map(win => waitForWindowReady(win));
    for (const win of windows) {
      try {
        if (win.isDestroyed() || win.webContents.isDestroyed()) {
          windowReadyResolvers.get(win.id)?.();
          continue;
        }
        win.webContents.send(QUITTING_CHANNEL);
      } catch (error) {
        log.warn("窗口退出通知失败:", error);
        windowReadyResolvers.get(win.id)?.();
      }
    }
    await Promise.all(ready);
    await PiSessionHost.shutdown();
    await insightCandidateScheduler.pause();

    pluginBackends.beginDrain();
    await setPluginBackendsPaused(true);
    await pluginBackends.dispose();

    contentExecutor.dispose();

    globalShortcut.unregisterAll();
    deps.getTrayManager()?.destroyTray();

    await mcpModule.disconnectAll();
    collaborationModule.shutdown();
    shutdownLocalContent();
  } catch (error) {
    log.error("受控退出流程出错:", error);
  } finally {
    finish();
  }
}

function waitForWindowReady(win: BrowserWindow, strict = false): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      win.removeListener("closed", onClosed);
      windowReadyResolvers.delete(win.id);
      if (strict && error) reject(new Error(error));
      else resolve();
    };
    const onClosed = () => finish(strict ? "窗口在保存确认前关闭，迁移未交接" : undefined);
    const timer = setTimeout(
      () => finish(strict ? "等待窗口保存确认超时，迁移未交接" : undefined),
      WINDOW_READY_TIMEOUT_MS
    );
    win.once("closed", onClosed);
    windowReadyResolvers.set(win.id, finish);
  });
}
