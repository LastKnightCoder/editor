/** 剪藏任务、连接身份与主窗口执行生命周期。 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import type Database from "better-sqlite3";
import sharp from "sharp";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import { libraryRegistry } from "../../services/library-storage/host";
import { fileContextForEvent } from "../../services/library-storage/request";
import { liveWebArchives } from "../tables/web-archive";
import {
  CLIP_IMAGE_MAX_BYTES,
  type ClipArchiveRecord,
  type ClipEventNotification,
  type ClipOpenParams,
  type ClipStartParams,
  type ClipStartResult,
  type ClipTargetsResult,
  type ClipUploadImageParams,
  type ClipUploadImageResult,
} from "@tau/shared/browser-companion";
import { normalizeWebPageUrl } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";
import { getMainWindows } from "../../windows/main-window";
import databaseModule from "../database";
import { listArchivesForUrls } from "./clip-archives";
import { getClipTargets, parseIntArray } from "./clip-targets";

const UPLOAD_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 90_000;

interface BridgePending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

function currentDatabase(): Database.Database {
  const db = databaseModule.getCurrentDatabase();
  if (!db?.open) throw new Error("Tau 还没有打开知识库");
  return db;
}

// ———————— 渲染端剪藏桥 ————————

export interface ClipTask {
  owner: string;
  context: LibraryFileContext;
  params: ClipStartParams;
  senderId: number;
  notify: (event: ClipEventNotification) => void;
  event?: ClipEventNotification;
  projectItemId?: number;
  revision?: string;
  contentId?: number;
  webClipId?: number;
  originalResourcePath?: string;
  committing?: boolean;
  prepared?: boolean;
  time: number;
  timer?: NodeJS.Timeout;
}

export function taskDatabase(task: ClipTask): Database.Database {
  const db = databaseModule.getDatabase(task.context.databaseName);
  if (
    !db?.open ||
    databaseModule.commandConnection(task.context.databaseName).connectionId !==
      task.context.connectionId
  )
    throw new Error("DATABASE_CONNECTION_CHANGED: 原资料库连接已失效");
  libraryRegistry.location(task.context.databaseName, task.context.locationId);
  return db;
}

export function assertClipTarget(db: Database.Database, params: ClipStartParams): void {
  if (params.updateEntityId) {
    const archive = listArchivesForUrls(db, [params.url])
      .get(params.url)
      ?.find(
        item =>
          item.target === params.target &&
          item.entityId === params.updateEntityId &&
          (params.target !== "project" || item.containerId === params.projectId) &&
          (params.target !== "notebook" || item.containerId === params.notebookId)
      );
    if (!archive) throw new Error("归档目标已删除或不属于本页，请刷新目标");
  }
  if (params.target === "project") {
    const projectId = params.projectId;
    if (!projectId) throw new Error("项目编号无效");
    const project = db
      .prepare(
        "SELECT children FROM project WHERE id = ? AND COALESCE(archived, 0) = 0 AND COALESCE(project_type, 'document-tree') = 'document-tree'"
      )
      .get(params.projectId) as SqliteRow | undefined;
    if (!project) throw new Error("项目已不存在或不可用");
    if (params.parentProjectItemId) {
      const pending = parseIntArray(project.children),
        visited = new Set<number>();
      let found = false;
      while (pending.length) {
        const id = pending.pop();
        if (id === undefined) break;
        if (visited.has(id)) continue;
        visited.add(id);
        const item = db
          .prepare("SELECT children, projects, project_item_type FROM project_item WHERE id = ?")
          .get(id) as SqliteRow | undefined;
        if (!item) continue;
        const children = parseIntArray(item.children);
        if (
          id === params.parentProjectItemId &&
          (item.project_item_type === "document" || children.length > 0) &&
          parseIntArray(item.projects).includes(projectId)
        )
          found = true;
        pending.push(...children);
      }
      if (!found) throw new Error("所选目录已不属于该项目");
    }
  }
  if (
    params.target === "notebook" &&
    !db
      .prepare("SELECT id FROM vibe_learning_project WHERE id = ? AND COALESCE(archived, 0) = 0")
      .get(params.notebookId)
  )
    throw new Error("Notebook 已不存在或不可用");
}

export class ClipRendererBridge {
  private readonly pending = new Map<string, BridgePending & { senderId: number }>();
  private readonly tasks = new Map<string, ClipTask>();
  private readonly contexts = new Map<
    string,
    { owner: string; context: LibraryFileContext; time: number; uploads: number; urls: Set<string> }
  >();
  private readonly windows = new Set<number>();

  private requireMainWindow() {
    const [win] = getMainWindows();
    if (!win || win.isDestroyed()) throw new Error("请先打开 Tau 主窗口后再剪藏");
    if (!this.windows.has(win.webContents.id)) {
      const id = win.webContents.id;
      this.windows.add(id);
      const fail = () => {
        for (const [key, entry] of this.pending)
          if (entry.senderId === id) {
            clearTimeout(entry.timer);
            entry.reject(new Error("Tau 主窗口已重载，请重新剪藏"));
            this.pending.delete(key);
          }
        for (const [taskId, task] of this.tasks)
          if (task.senderId === id && !task.event?.type.match(/^(done|error)$/))
            this.emitEvent(
              {
                taskId,
                url: task.params.url,
                type: "error",
                error: "Tau 主窗口已重载，请重新剪藏",
              },
              id
            );
      };
      win.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) fail();
      });
      win.webContents.on("render-process-gone", fail);
      win.webContents.once("destroyed", () => {
        fail();
        this.windows.delete(id);
      });
    }
    return win;
  }

  private context(contextId: string, owner: string, requireCurrent = true) {
    const entry = this.contexts.get(contextId);
    if (!entry || entry.owner !== owner) throw new Error("剪藏目标已失效，请刷新目标");
    const current = fileContextForEvent({ sender: this.requireMainWindow().webContents });
    if (
      (requireCurrent &&
        (current.connectionId !== entry.context.connectionId ||
          current.locationId !== entry.context.locationId)) ||
      databaseModule.commandConnection(entry.context.databaseName).connectionId !==
        entry.context.connectionId
    )
      throw new Error("资料库已切换，请刷新剪藏目标");
    return entry;
  }

  async targets(raw: unknown, owner: string): Promise<ClipTargetsResult> {
    const context = fileContextForEvent({ sender: this.requireMainWindow().webContents });
    const db = databaseModule.getDatabase(context.databaseName);
    if (!db?.open) throw new Error("资料库尚未连接");
    const result = await getClipTargets(raw, db);
    let contextId = [...this.contexts].find(
      ([, entry]) =>
        entry.owner === owner &&
        entry.context.connectionId === context.connectionId &&
        entry.context.locationId === context.locationId &&
        Date.now() - entry.time < 30 * 60_000
    )?.[0];
    if (!contextId) {
      contextId = randomUUID();
      this.contexts.set(contextId, {
        owner,
        context,
        time: Date.now(),
        uploads: 0,
        urls: new Set(),
      });
    }
    this.context(contextId, owner);
    for (const [id, entry] of this.contexts)
      if (id !== contextId && !entry.uploads && Date.now() - entry.time > 30 * 60_000)
        this.contexts.delete(id);
    for (const [id, task] of this.tasks)
      if (task.event?.type !== "progress" && task.event && Date.now() - task.time > 10 * 60_000)
        this.tasks.delete(id);
    const url = normalizeWebPageUrl(String((raw as { url?: unknown })?.url ?? ""));
    return {
      ...result,
      contextId,
      tasks: [...this.tasks.values()]
        .filter(
          task =>
            task.owner === owner &&
            task.context.connectionId === context.connectionId &&
            task.params.url === url
        )
        .flatMap(task =>
          task.event
            ? [task.event]
            : [
                {
                  taskId: task.params.taskId,
                  url: task.params.url,
                  type: "progress" as const,
                  target: task.params.target,
                  translated: Boolean(task.params.translateToChinese),
                  chars: 0,
                },
              ]
        ),
    };
  }

  private callRenderer<T>(
    channel: string,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<T> {
    const win = this.requireMainWindow(),
      requestId = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("Tau 主窗口响应超时，请稍后重试"));
      }, timeoutMs);
      this.pending.set(requestId, {
        resolve: value => resolve(value as T),
        reject,
        timer,
        senderId: win.webContents.id,
      });
      win.webContents.send(channel, { requestId, ...payload });
    });
  }

  async uploadImage(params: ClipUploadImageParams, owner: string): Promise<ClipUploadImageResult> {
    const entry = this.context(params.contextId, owner);
    if (entry.uploads >= 3) throw new Error("图片上传繁忙，请稍后重试");
    entry.uploads++;
    try {
      const bytes = Buffer.from(params.dataBase64, "base64");
      if (bytes.length > CLIP_IMAGE_MAX_BYTES) throw new Error("图片超过单图限制");
      const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
      const formats: Record<string, string> = {
        png: "png",
        jpeg: "jpg",
        webp: "webp",
        gif: "gif",
        avif: "avif",
      };
      const extension = metadata.format && formats[metadata.format];
      if (
        !extension ||
        !metadata.width ||
        !metadata.height ||
        metadata.width * metadata.height * (metadata.pages ?? 1) > 40_000_000
      )
        throw new Error("图片格式不支持或像素过大");
      const result = await this.callRenderer<ClipUploadImageResult>(
        "browser-bridge:clip-upload-image",
        {
          params: {
            ...params,
            mimeType: `image/${metadata.format}`,
            fileName: `clip-image.${extension}`,
          },
          context: entry.context,
        },
        UPLOAD_TIMEOUT_MS
      );
      this.context(params.contextId, owner);
      if (!result || typeof result.url !== "string") throw new Error("图片存储未返回有效地址");
      if (result.url.startsWith("~/.editor/"))
        resolveLibraryResourcePath(result.url, entry.context);
      else if (!["http:", "https:"].includes(new URL(result.url).protocol))
        throw new Error("图片存储地址协议无效");
      entry.urls.add(result.url);
      return result;
    } finally {
      entry.uploads--;
    }
  }

  async startClip(
    params: ClipStartParams,
    owner: string,
    onEvent: (event: ClipEventNotification) => void
  ): Promise<ClipStartResult> {
    const previous = this.tasks.get(params.taskId);
    if (previous) {
      if (
        previous.owner !== owner ||
        previous.params.contextId !== params.contextId ||
        previous.params.url !== params.url
      )
        throw new Error("剪藏请求身份重复");
      if (previous.event?.type === "error") throw new Error(previous.event.error);
      return previous.event?.type === "done"
        ? { status: "done", archive: previous.event.archive }
        : { status: "running", taskId: params.taskId };
    }
    const entry = this.context(params.contextId, owner);
    if (Object.values(params.imageMap ?? {}).some(url => !entry.urls.has(url)))
      throw new Error("图片不属于本次资料库上传");
    const task: ClipTask = {
      owner,
      params,
      context: entry.context,
      notify: onEvent,
      senderId: this.requireMainWindow().webContents.id,
      time: Date.now(),
    };
    const db = taskDatabase(task);
    assertClipTarget(db, params);
    if (
      params.updateEntityId &&
      [...this.tasks.values()].some(
        other =>
          other.context.connectionId === task.context.connectionId &&
          other.params.target === params.target &&
          other.params.updateEntityId === params.updateEntityId &&
          (!other.event || other.event.type === "progress")
      )
    )
      throw new Error("该归档正在更新，请稍后重试");
    for (const url of Object.values(params.imageMap ?? {})) entry.urls.delete(url);
    task.timer = setTimeout(() => {
      this.emitEvent(
        { taskId: params.taskId, url: params.url, type: "error", error: "剪藏任务超时，请重试" },
        task.senderId
      );
    }, 30 * 60_000);
    task.timer.unref();
    this.tasks.set(params.taskId, task);
    try {
      return await this.callRenderer<ClipStartResult>(
        "browser-bridge:clip-start",
        { taskId: params.taskId, params, context: task.context },
        START_TIMEOUT_MS
      );
    } catch (error) {
      this.emitEvent(
        {
          taskId: params.taskId,
          url: params.url,
          type: "error",
          error: error instanceof Error ? error.message : "剪藏失败",
        },
        task.senderId
      );
      throw error;
    }
  }

  task(taskId: string, senderId: number): ClipTask {
    const task = this.tasks.get(taskId);
    if (!task || task.senderId !== senderId || (task.event && task.event.type !== "progress"))
      throw new Error("剪藏任务已结束或失效");
    taskDatabase(task);
    return task;
  }

  assertOpen(params: ClipOpenParams, owner: string): void {
    if (params.contextId) this.context(params.contextId, owner);
    const db = currentDatabase();
    if (
      params.connectionId &&
      databaseModule.commandConnection(basename(db.name)).connectionId !== params.connectionId
    )
      throw new Error("资料库已切换，请刷新归档列表");
    const found = db
      .prepare(
        `SELECT 1 FROM (${liveWebArchives}) WHERE target = ? AND entity_id = ? AND (? IS NULL OR container_id = ?)`
      )
      .get(params.target, params.entityId, params.containerId ?? null, params.containerId ?? null);
    if (!found) throw new Error("归档目标已删除，请刷新列表");
  }

  resolveResult(
    requestId: string,
    result: unknown,
    error: string | undefined,
    senderId: number
  ): void {
    const entry = this.pending.get(requestId);
    if (!entry || entry.senderId !== senderId) return;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    if (error) entry.reject(new Error(error));
    else entry.resolve(result);
  }

  emitEvent(event: ClipEventNotification, senderId: number): void {
    const task = this.tasks.get(event.taskId);
    if (
      !task ||
      task.senderId !== senderId ||
      event.url !== task.params.url ||
      (task.event && task.event.type !== "progress")
    )
      return;
    if (event.type === "done") return; // 成功只能来自主进程提交回执。
    if (event.type === "progress" && (!Number.isSafeInteger(event.chars) || event.chars < 0))
      return;
    if (event.type === "progress")
      event = {
        ...event,
        target: task.params.target,
        translated: Boolean(task.params.translateToChinese),
      };
    if (event.type === "error") {
      if (typeof event.error !== "string") return;
      event = { ...event, error: event.error.slice(0, 512) };
      if (!event.cancelled)
        console.warn("[browser-companion] 剪藏任务失败", {
          taskId: event.taskId,
          target: task.params.target,
        });
    }
    task.event = event;
    task.time = Date.now();
    task.notify(event);
    if (event.type === "error") {
      this.retainTerminal(task);
      const win = getMainWindows().find(item => item.webContents.id === task.senderId);
      if (win && !win.isDestroyed())
        win.webContents.send("browser-bridge:clip-cancel", { taskId: event.taskId });
      task.notify = () => undefined;
      task.params.html = "";
      task.params.noteNodes = undefined;
      task.params.imageMap = undefined;
    }
  }

  private retainTerminal(task: ClipTask): void {
    clearTimeout(task.timer);
    task.timer = setTimeout(() => this.tasks.delete(task.params.taskId), 10 * 60_000);
    task.timer.unref();
  }

  complete(task: ClipTask, archive: ClipArchiveRecord): void {
    if (task.event && task.event.type !== "progress") return;
    const event: ClipEventNotification = {
      taskId: task.params.taskId,
      url: task.params.url,
      type: "done",
      archive,
    };
    this.retainTerminal(task);
    task.event = event;
    task.time = Date.now();
    task.params.html = "";
    task.params.noteNodes = undefined;
    task.params.imageMap = undefined;
    task.notify(event);
    task.notify = () => undefined;
  }
}
