import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { app, BrowserWindow, ipcMain, net, screen, shell, type IpcMainInvokeEvent } from "electron";
import log from "electron-log";
import type {
  AppFeedbackEnvironment,
  AppFeedbackLogInfo,
  AppFeedbackNotice,
  AppFeedbackOpenOptions,
  AppFeedbackReplyInput,
  AppFeedbackReplyResult,
  AppFeedbackResult,
  AppFeedbackSubmitInput,
  FeedbackCapture,
  FeedbackCaptureSource,
} from "@/types/app-feedback";
import {
  findFeedbackWindow,
  getMainWindows,
  hideFeedbackWindow,
  routeNotification,
  showFeedbackWindow,
} from "../windows";
import { API_ORIGIN } from "../services/plugin-center";
import { visitorHeaders } from "../services/plugin-center-visitor";
import {
  FeedbackCommandError,
  collectAppLog,
  compressPerfSnapshot,
  encodeFeedback,
  encodeReply,
  feedbackResult,
  logFileBytes,
  readFeedbackResponse,
  readInboxResponse,
  readReplyResponse,
  validateInput,
  validateReply,
} from "../services/app-feedback";
import {
  applyOwnReply,
  EMPTY_INBOX,
  isPollDue,
  isUnread,
  markSeen,
  pullInbox,
  readInbox,
  shouldPoll,
  snapshotOf,
  type InboxState,
} from "../services/app-feedback-inbox";
import { notificationT } from "./notification-locale";
import { setupLogger } from "./logger";
import { buildSnapshot, captureVideoFeedback } from "./perf-monitor";

/**
 * 用户反馈：独立反馈窗口的主进程侧——截图、环境信息、日志收集与提交。
 * 匿名凭证只在主进程使用（与插件中心共用安装级身份），渲染端只拿到提交结果。
 * 「我的反馈」收件箱在这里落盘并按协议轮询，未读数广播给各窗口，需要用户注意的变化发通知。
 */

// 不可截取的窗口：反馈窗口自身与常驻的隐藏/透明窗口
const HIDDEN_ROUTES = ["/feedback", "/notification-host"];
const ANNOTATE_SIZE = { width: 880, height: 680 };
/** 每小时看一次是否到点：6 小时周期、拉取失败后的重试与休眠唤醒都落在同一个检查上 */
const POLL_TICK_MS = 3600_000;
/** 启动后稍等再拉，避开启动期的磁盘与网络争用 */
const STARTUP_POLL_DELAY_MS = 15_000;
const NOTICE_EXCERPT = 60;

const pendingCaptures: FeedbackCapture[] = [];
/** 要打开的对话：窗口还在加载时先放着，挂载后由渲染端取走 */
let pendingThread: string | null = null;
let sourcePage: string | null = null;
const boundsBeforeAnnotate = new WeakMap<BrowserWindow, Electron.Rectangle>();

let inbox: InboxState = EMPTY_INBOX;
let queue: Promise<unknown> = Promise.resolve();
let syncing = false;

const routeOf = (win: BrowserWindow) => {
  try {
    return new URL(win.webContents.getURL()).hash.slice(1).split("?")[0];
  } catch {
    return "";
  }
};

function labelOf(win: BrowserWindow) {
  const mains = getMainWindows();
  if (mains.includes(win)) return mains.length > 1 ? `主窗口 ${mains.indexOf(win) + 1}` : "主窗口";
  return win.getTitle() || "窗口";
}

function capturable(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(
    win =>
      !win.isDestroyed() &&
      win.isVisible() &&
      !win.isMinimized() &&
      !HIDDEN_ROUTES.includes(routeOf(win))
  );
}

async function capture(win: BrowserWindow): Promise<FeedbackCapture> {
  const image = await win.webContents.capturePage();
  if (image.isEmpty())
    throw new FeedbackCommandError(
      "FEEDBACK_CAPTURE_FAILED",
      "没能截取这个窗口，请确认它没有最小化"
    );
  return { png: new Uint8Array(image.toPNG()), source: labelOf(win) };
}

async function openFeedback(source: BrowserWindow | null, options: AppFeedbackOpenOptions = {}) {
  if (options.page !== undefined) sourcePage = options.page;
  void captureVideoFeedback(source?.webContents.id).catch(() =>
    log.warn("[app-feedback] 视频现场采集未完成")
  );
  if (options.capture && source && !source.isDestroyed())
    pendingCaptures.push(await capture(source));
  const win = showFeedbackWindow(source);
  if (options.feedbackId) pendingThread = options.feedbackId;
  // 事件只提醒取走暂存内容；监听尚未挂载时由挂载后的首次读取补上。
  if (pendingThread) win.webContents.send("app-feedback:open-thread");
  if (pendingCaptures.length) win.webContents.send("app-feedback:pending");
}

/** 从托盘等非窗口入口打开 */
export function openFeedbackWindow() {
  void openFeedback(getMainWindows()[0] ?? null, { page: null }).catch(error =>
    log.error("[app-feedback] 打开反馈窗口失败:", error)
  );
}

function environment(): AppFeedbackEnvironment {
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    osVersion: process.getSystemVersion?.() ?? os.release(),
    arch: process.arch,
    page: sourcePage,
    locale: app.getLocale(),
  };
}

function setAnnotating(win: BrowserWindow, annotating: boolean) {
  if (annotating) {
    if (boundsBeforeAnnotate.has(win)) return;
    const bounds = win.getBounds();
    boundsBeforeAnnotate.set(win, bounds);
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(Math.max(bounds.width, ANNOTATE_SIZE.width), area.width);
    const height = Math.min(Math.max(bounds.height, ANNOTATE_SIZE.height), area.height);
    // 向左展开为主：反馈窗口通常贴在屏幕右侧
    const x = Math.max(
      area.x,
      Math.min(bounds.x + bounds.width - width, area.x + area.width - width)
    );
    const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
    win.setBounds({ x, y, width, height }, true);
    return;
  }
  const previous = boundsBeforeAnnotate.get(win);
  boundsBeforeAnnotate.delete(win);
  if (previous) win.setBounds(previous, true);
}

async function collectLogs(logs: { app: boolean; perf: boolean }) {
  const { logDir, sessionLogPath } = setupLogger();
  return {
    log: logs.app ? await collectAppLog(logDir, sessionLogPath) : null,
    perf: logs.perf ? await compressPerfSnapshot(await buildSnapshot()) : null,
  };
}

/** 带匿名身份 POST 到反馈服务；拿不到身份或连不上时归为可重试的网络失败 */
async function post(
  route: string,
  encoded: { body: Uint8Array<ArrayBuffer>; contentType: string }
) {
  const offline = (message: string): Extract<AppFeedbackResult, { ok: false }> => ({
    ok: false,
    reason: "network",
    message,
    code: "FEEDBACK_NETWORK_UNAVAILABLE",
  });
  let headers: Record<string, string>;
  try {
    headers = await visitorHeaders(API_ORIGIN, true);
  } catch {
    return offline("没能连上反馈服务，请检查网络后重试");
  }
  try {
    return await net.fetch(`${API_ORIGIN}${route}`, {
      method: "POST",
      headers: { ...headers, "X-Tau-Visitor": "1", "Content-Type": encoded.contentType },
      body: encoded.body,
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return offline("没能连上服务器，内容已保留，联网后再发一次就行");
  }
}

const inboxFile = () => path.join(app.getPath("userData"), "feedback-inbox.json");

/** 收件箱的变更串行执行：拉取与已读、回复交错时不会互相覆盖 */
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

async function saveInbox() {
  const file = inboxFile();
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(inbox));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, file);
  } catch (error) {
    log.warn("[app-feedback] 保存反馈收件箱失败:", error);
  } finally {
    await fs
      .rm(temporary, { force: true })
      .catch(error => log.warn("[app-feedback] 清理收件箱临时文件失败:", error));
  }
}

function publish() {
  const snapshot = snapshotOf(inbox);
  for (const win of [...getMainWindows(), findFeedbackWindow()])
    if (win && !win.isDestroyed()) win.webContents.send("app-feedback:changed", snapshot);
}

async function fetchInboxPage(headers: Record<string, string>, since: string | null) {
  const query = since ? `?since=${encodeURIComponent(since)}` : "";
  try {
    const response = await net.fetch(`${API_ORIGIN}/v1/app-feedback/mine${query}`, {
      headers: { ...headers, "X-Tau-Visitor": "1" },
      signal: AbortSignal.timeout(30_000),
    });
    return await readInboxResponse(response);
  } catch {
    return null;
  }
}

/** 通知里的一行摘要：取首行并截断 */
function excerpt(text: string) {
  const line = text.trim().split("\n")[0];
  return line.length > NOTICE_EXCERPT ? `${line.slice(0, NOTICE_EXCERPT - 1)}…` : line;
}

/** 只有「需要你补充」与「已处理」发通知；开发者的普通回复只标未读 */
function notify(notice: AppFeedbackNotice) {
  if (notice.kind === "reply") return;
  routeNotification(
    {
      id: `app-feedback:${notice.feedbackId}:${notice.kind}`,
      title: notificationT(`feedback.${notice.kind}.title`),
      body: [
        excerpt(notice.message),
        notificationT(
          notice.kind === "waiting_user" ? "feedback.clickReply" : "feedback.clickView"
        ),
      ].join(" · "),
      source: notificationT("feedback.source"),
      icon: "messageSquare",
      tone: notice.kind === "done" ? "ok" : "neutral",
      actions: [{ label: notificationT("action.view"), primary: true, reveal: true }],
    },
    { kind: "main", handlers: [() => openFeedback(null, { feedbackId: notice.feedbackId })] }
  );
}

async function pull() {
  let headers: Record<string, string>;
  try {
    headers = await visitorHeaders(API_ORIGIN, true);
  } catch {
    log.info("[app-feedback] 拿不到匿名身份，收件箱本次不拉取");
    return;
  }
  const pulled = await pullInbox(inbox, since => fetchInboxPage(headers, since), Date.now());
  // 一页都没拿到（多半离线）：时钟不动，下次到点重试
  if (pulled.state === inbox) {
    log.info("[app-feedback] 收件箱一页都没拉到，下次到点重试");
    return;
  }
  if (!pulled.complete)
    log.warn("[app-feedback] 收件箱拉取中途失败，已保留拉到的部分，下次从断点继续");
  inbox = pulled.state;
  await saveInbox();
  publish();
  for (const notice of pulled.notices) notify(notice);
}

/** 拉一次收件箱；进行中的拉取被同时到达的请求共用 */
function syncInbox(): Promise<void> {
  if (syncing) return queue.then(() => undefined);
  syncing = true;
  return exclusive(async () => {
    try {
      await pull();
    } finally {
      syncing = false;
    }
  });
}

async function submit(input: AppFeedbackSubmitInput): Promise<AppFeedbackResult> {
  const { message } = validateInput(input);
  const env = environment();
  const page = input.page === undefined ? env.page : input.page;
  const context = input.includeContext
    ? Object.fromEntries(
        Object.entries({ ...env, page, theme: input.theme }).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1]
        )
      )
    : null;
  const encoded = await encodeFeedback({
    meta: { kind: input.kind, message, context, clientRequestId: input.clientRequestId },
    images: input.images,
    ...(await collectLogs(input.logs)),
  });
  const sent = await post("/v1/app-feedback", encoded);
  const result = sent instanceof Response ? await readFeedbackResponse(sent) : sent;
  if (result.ok) {
    // 刚提交的反馈要等下一次增量才会出现在列表里，先记下来才有资格轮询
    await exclusive(async () => {
      await ready;
      if (inbox.known.includes(result.id) || inbox.items.some(item => item.id === result.id))
        return;
      inbox = { ...inbox, revision: inbox.revision + 1, known: [...inbox.known, result.id] };
      await saveInbox();
    });
    log.info(`[app-feedback] 反馈已提交 ${result.id}`);
  } else log.warn(`[app-feedback] 反馈提交失败 ${statusOf(sent)} ${result.reason}`);
  return result;
}

/** 日志用：0 表示请求根本没发出去（离线或拿不到身份） */
const statusOf = (sent: Response | Extract<AppFeedbackResult, { ok: false }>) =>
  sent instanceof Response ? sent.status : 0;

async function reply(input: AppFeedbackReplyInput): Promise<AppFeedbackReplyResult> {
  const { body } = validateReply(input);
  const encoded = await encodeReply({
    meta: { body, clientRequestId: input.clientRequestId },
    images: input.images,
    ...(await collectLogs(input.logs)),
  });
  const sent = await post(
    `/v1/app-feedback/${encodeURIComponent(input.feedbackId)}/replies`,
    encoded
  );
  const result = sent instanceof Response ? await readReplyResponse(sent) : sent;
  if (result.ok) log.info(`[app-feedback] 已回复 ${input.feedbackId}`);
  else log.warn(`[app-feedback] 回复失败 ${statusOf(sent)} ${result.reason}`);
  return result;
}

/** 回复与并入串行执行：服务端返回的条目不会覆盖拉取刚并入的更新版本 */
const sendReply = (input: AppFeedbackReplyInput) =>
  exclusive(async () => {
    await ready;
    const result = await reply(input);
    if (result.ok) {
      inbox = applyOwnReply(inbox, result.item, Date.now());
      await saveInbox();
      publish();
    }
    return result;
  });

const senderWindow = (event: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender);

async function loadInbox() {
  try {
    inbox = readInbox(JSON.parse(await fs.readFile(inboxFile(), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log.warn("[app-feedback] 读取反馈收件箱失败:", error);
  }
}

let ready: Promise<void>;

const init = async () => {
  ready = loadInbox();
  const snapshot = async () => {
    await ready;
    return snapshotOf(inbox);
  };
  ipcMain.handle("app-feedback:open", (event, options?: AppFeedbackOpenOptions) =>
    feedbackResult(() => openFeedback(senderWindow(event), options))
  );
  ipcMain.handle("app-feedback:take-pending", () => pendingCaptures.splice(0));
  ipcMain.handle("app-feedback:take-thread", () => {
    const id = pendingThread;
    pendingThread = null;
    return id;
  });
  ipcMain.handle("app-feedback:inbox", snapshot);
  // 打开「我的反馈」时拉一次：还有未结束的反馈才发请求
  ipcMain.handle("app-feedback:sync", () =>
    feedbackResult(async () => {
      await ready;
      if (shouldPoll(inbox, Date.now())) await syncInbox();
      return snapshotOf(inbox);
    })
  );
  ipcMain.handle("app-feedback:mark-seen", (_event, feedbackId: string) =>
    exclusive(async () => {
      await ready;
      const item = inbox.items.find(entry => entry.id === feedbackId);
      if (!item || !isUnread(inbox, item)) return;
      inbox = markSeen(inbox, item);
      await saveInbox();
      publish();
    })
  );
  ipcMain.handle("app-feedback:hide", event => {
    const win = findFeedbackWindow();
    if (!win || senderWindow(event) !== win) return;
    setAnnotating(win, false);
    hideFeedbackWindow();
  });
  ipcMain.handle("app-feedback:list-windows", (): FeedbackCaptureSource[] => {
    const mains = getMainWindows();
    return capturable()
      .sort((a, b) => Number(mains.includes(b)) - Number(mains.includes(a)))
      .map(win => ({ id: win.id, label: labelOf(win) }));
  });
  ipcMain.handle("app-feedback:capture", (_event, windowId: number) =>
    feedbackResult(async () => {
      const win = capturable().find(item => item.id === windowId);
      if (!win)
        throw new FeedbackCommandError("FEEDBACK_WINDOW_UNAVAILABLE", "这个窗口已经关闭或最小化");
      return capture(win);
    })
  );
  ipcMain.handle("app-feedback:environment", environment);
  ipcMain.handle("app-feedback:log-info", async (): Promise<AppFeedbackLogInfo> => {
    const { logDir, sessionLogPath } = setupLogger();
    return { appLogBytes: await logFileBytes(logDir, sessionLogPath) };
  });
  ipcMain.handle("app-feedback:reveal-logs", () =>
    shell.showItemInFolder(setupLogger().sessionLogPath)
  );
  ipcMain.handle("app-feedback:set-annotating", (event, annotating: boolean) => {
    const win = senderWindow(event);
    if (win && win === findFeedbackWindow()) setAnnotating(win, annotating);
  });
  ipcMain.handle("app-feedback:submit", (_event, input: AppFeedbackSubmitInput) =>
    feedbackResult(() => submit(input))
  );
  ipcMain.handle("app-feedback:reply", (_event, input: AppFeedbackReplyInput) =>
    feedbackResult(() => sendReply(input))
  );
  await ready;
  const tick = () => {
    if (isPollDue(inbox, Date.now())) void syncInbox();
  };
  setInterval(tick, POLL_TICK_MS);
  setTimeout(tick, STARTUP_POLL_DELAY_MS);
  log.info("[app-feedback] 反馈模块已初始化");
};

export default { init };
