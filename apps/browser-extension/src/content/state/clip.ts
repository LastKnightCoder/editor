/**
 * 网页整页剪藏状态控制：
 * - 管理自定义正文区块、Tau 可选目标（项目/文章/卡片/Notebook）加载、防盗链图片会话代拉、
 *   以及提交 Tau 后的同步/后台流式进度监听。
 */
import {
  COMPANION_METHODS,
  type ClipArchiveRecord,
  type ClipEngine,
  type ClipEventNotification,
  type ClipOpenParams,
  type ClipStartParams,
  type ClipStartResult,
  type ClipTargetKind,
  type ClipTargetsResult,
  type ClipUploadImageParams,
  type ClipUploadImageResult,
} from "@tau/shared/browser-companion";
import { clipTranslator } from "../clip.i18n";
import { pageKeyOf } from "../../shared/messages";
import { hostSupportsMethod, isUnsupportedMethodError } from "../../shared/compat";
import { storageGet } from "../../shared/chrome-storage";
import { noteDraftKey } from "../../shared/note-storage";
import type { BackgroundBridge } from "../bridge";
import { extractClipSource, extractQuickMarkdown, uploadClipImages } from "../page/clip-dom";
import { getState, initialClip, patchClip, showToast } from "./store";

export interface ClipSubmitOptions {
  title: string;
  target: ClipTargetKind;
  engine: ClipEngine;
  translateToChinese: boolean;
  projectId?: number;
  parentProjectItemId?: number;
  notebookId?: number;
  tags?: string[];
  updateEntityId?: number;
  syncNotes: boolean;
  downloadImages: boolean;
}

const isNonEmptyDraft = (nodes: unknown): nodes is unknown[] => {
  if (!Array.isArray(nodes) || nodes.length === 0) return false;
  const hasContent = (item: unknown): boolean => {
    const node = item as { type?: string; text?: unknown; children?: unknown[] };
    if (!node || typeof node !== "object") return false;
    if (typeof node.text === "string") return node.text.trim().length > 0;
    if (node.type && node.type !== "paragraph") return true;
    return Array.isArray(node.children) && node.children.some(hasContent);
  };
  return nodes.some(hasContent);
};

const describeElement = (el: Element): string => {
  const heading = el.querySelector("h1, h2, h3, h4")?.textContent?.replace(/\s+/g, " ").trim();
  if (heading) return heading.slice(0, 32);
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  if (text) return `${text.slice(0, 26)}${text.length > 26 ? "…" : ""}`;
  return `<${el.tagName.toLowerCase()}>`;
};

export class PageClip {
  private url = "";
  private pageVersion = 0;
  private customRoot: Element | null = null;
  private uploadController?: AbortController;
  private activeTaskId: string | null = null;
  private terminalTaskId: string | null = null;
  private targetVersion = 0;

  constructor(private readonly bridge: BackgroundBridge) {}

  setPage(url: string): void {
    if (pageKeyOf(url) === pageKeyOf(this.url)) return;
    this.uploadController?.abort();
    this.activeTaskId = null;
    this.terminalTaskId = null;
    this.url = url;
    this.pageVersion += 1;
    this.customRoot = null;
    patchClip(initialClip());
  }

  dispose(): void {
    this.uploadController?.abort();
    this.pageVersion++;
    this.activeTaskId = null;
  }

  /** 读取本页正文统计与本地草稿状态（离线也可用） */
  inspectPage(): void {
    const source = extractClipSource(document, this.customRoot);
    patchClip({
      wordCount: source.wordCount,
      imageCount: source.imageUrls.length,
      author: source.author,
      regionLabel: this.customRoot ? describeElement(this.customRoot) : null,
    });
    const version = this.pageVersion;
    void storageGet<unknown>(noteDraftKey(pageKeyOf(this.url)))
      .then(draft => {
        if (version !== this.pageVersion) return;
        patchClip({ hasDraftNote: isNonEmptyDraft(draft) });
      })
      .catch(() => undefined);
  }

  /** 从 Tau 拉取可选目标与本页已有归档记录 */
  async loadTargets(): Promise<void> {
    this.inspectPage();
    const { status } = getState();
    if (status.state !== "ready") return;
    if (!hostSupportsMethod(status, COMPANION_METHODS.clipTargets)) {
      patchClip({ loading: false, targets: null, unsupported: true, error: null });
      return;
    }
    const version = this.pageVersion;
    const request = ++this.targetVersion;
    const url = pageKeyOf(this.url);
    patchClip({ loading: true, unsupported: false, error: null });
    try {
      const targets = await this.bridge.rpc<ClipTargetsResult>(COMPANION_METHODS.clipTargets, {
        url,
      });
      if (version !== this.pageVersion || request !== this.targetVersion) return;
      this.acceptTargets(targets);
      patchClip({ loading: false, unsupported: false, error: null });
    } catch (error) {
      if (version !== this.pageVersion || request !== this.targetVersion) return;
      if (isUnsupportedMethodError(error)) {
        patchClip({ loading: false, targets: null, unsupported: true, error: null });
        return;
      }
      patchClip({
        loading: false,
        error: clipTranslator.t("error.targets"),
      });
    }
  }

  /** 面板就绪时静默拉取归档状态，让顶栏图标在已归档页面自动点亮 */
  async refreshArchivesSilently(): Promise<void> {
    const { status } = getState();
    if (status.state !== "ready") return;
    if (!hostSupportsMethod(status, COMPANION_METHODS.clipTargets)) {
      patchClip({ unsupported: true });
      return;
    }
    const version = this.pageVersion;
    const request = ++this.targetVersion;
    const url = pageKeyOf(this.url);
    try {
      const targets = await this.bridge.rpc<ClipTargetsResult>(COMPANION_METHODS.clipTargets, {
        url,
      });
      if (version !== this.pageVersion || request !== this.targetVersion) return;
      if (!getState().clip.submitting) this.acceptTargets(targets);
    } catch (error) {
      if (isUnsupportedMethodError(error)) patchClip({ unsupported: true });
      // 静默探测失败不打扰阅读
    }
  }

  startPicking(): void {
    patchClip({ picking: true });
  }

  cancelPicking(): void {
    patchClip({ picking: false });
  }

  selectRegion(element: Element): void {
    this.customRoot = element;
    patchClip({ picking: false });
    this.inspectPage();
  }

  resetRegion(): void {
    this.customRoot = null;
    patchClip({ picking: false });
    this.inspectPage();
  }

  async copyMarkdown(copiedToast: string): Promise<void> {
    const md = extractQuickMarkdown(document, this.customRoot);
    await navigator.clipboard.writeText(md);
    showToast(copiedToast);
  }

  async submit(options: ClipSubmitOptions): Promise<ClipStartResult | null> {
    const state = getState();
    if (
      state.status.state !== "ready" ||
      state.clip.submitting ||
      state.clip.running ||
      !state.clip.targets?.contextId
    )
      return null;
    const contextId = state.clip.targets.contextId;
    const taskId = crypto.randomUUID();
    this.activeTaskId = taskId;
    this.terminalTaskId = null;
    const controller = new AbortController();
    this.uploadController = controller;
    const version = this.pageVersion;
    const url = pageKeyOf(this.url);
    patchClip({ error: null, submitting: true, lastArchive: null });

    try {
      const source = extractClipSource(document, this.customRoot);
      const html = source.html;
      const annotations = options.syncNotes
        ? state.annotations.map(item => ({ color: item.color, text: item.text, note: item.note }))
        : undefined;
      const draftPromise =
        options.syncNotes && options.target === "project"
          ? storageGet<unknown>(noteDraftKey(url)).catch(() => undefined)
          : Promise.resolve(undefined);
      let imageMap: Record<string, string> | undefined;

      if (options.downloadImages && source.imageUrls.length > 0) {
        patchClip({ uploading: { done: 0, total: source.imageUrls.length } });
        imageMap = await uploadClipImages(
          source.imageUrls,
          (payload: Omit<ClipUploadImageParams, "contextId">) =>
            this.bridge.rpc<ClipUploadImageResult>(COMPANION_METHODS.clipUploadImage, {
              ...payload,
              contextId,
            }),
          (done, total) => {
            if (version === this.pageVersion) patchClip({ uploading: { done, total } });
          },
          controller.signal
        );
        if (version !== this.pageVersion) return null;
        patchClip({ uploading: null });
      }

      let noteNodes: unknown[] | undefined;
      if (options.syncNotes && options.target === "project") {
        const draft = await draftPromise;
        if (isNonEmptyDraft(draft)) noteNodes = draft;
      }

      if (version !== this.pageVersion || getState().clip.targets?.contextId !== contextId)
        return null;
      const params: ClipStartParams = {
        contextId,
        taskId,
        url,
        title: options.title.trim() || source.title || document.title || url,
        html,
        target: options.target,
        engine: options.engine,
        translateToChinese: options.engine === "llm" && options.translateToChinese,
        projectId: options.projectId,
        parentProjectItemId: options.parentProjectItemId,
        notebookId: options.notebookId,
        tags: options.tags,
        updateEntityId: options.updateEntityId,
        annotations: annotations?.length ? annotations : undefined,
        noteNodes,
        imageMap: imageMap && Object.keys(imageMap).length > 0 ? imageMap : undefined,
      };

      const result = await this.bridge.rpc<ClipStartResult>(COMPANION_METHODS.clipStart, params);
      if (version !== this.pageVersion || getState().clip.targets?.contextId !== contextId)
        return result;

      if (result.status === "done") {
        this.applyArchive(result.archive);
        return result;
      }

      if (this.terminalTaskId === taskId) return result;
      patchClip({
        running: {
          taskId: result.taskId,
          chars: 0,
          target: options.target,
          translated: Boolean(params.translateToChinese),
        },
        lastArchive: null,
      });
      return result;
    } catch (error) {
      if (version === this.pageVersion && getState().clip.targets?.contextId === contextId) {
        if (isUnsupportedMethodError(error)) {
          patchClip({ uploading: null, unsupported: true, error: null });
          return null;
        }
        patchClip({
          uploading: null,
          error: clipTranslator.t("error.failed"),
        });
      }
      return null;
    } finally {
      if (
        version === this.pageVersion &&
        (this.activeTaskId === taskId || this.terminalTaskId === taskId)
      )
        patchClip({ submitting: false, uploading: null });
      if (this.uploadController === controller) this.uploadController = undefined;
    }
  }

  onEvent(notification: ClipEventNotification): void {
    const { clip } = getState();
    if (pageKeyOf(notification.url) !== pageKeyOf(this.url)) return;
    if (notification.taskId !== this.activeTaskId || notification.taskId === this.terminalTaskId)
      return;

    if (notification.type === "progress") {
      if (clip.running) {
        patchClip({ running: { ...clip.running, chars: notification.chars } });
      }
      return;
    }
    if (notification.type === "done") {
      this.terminalTaskId = notification.taskId;
      patchClip({ running: null, error: null });
      this.applyArchive(notification.archive);
      return;
    }
    if (notification.type === "error") {
      this.terminalTaskId = notification.taskId;
      patchClip({ running: null, error: clipTranslator.t("error.failed") });
    }
  }

  private acceptTargets(targets: ClipTargetsResult): void {
    const previous = getState().clip;
    const contextChanged = previous.targets?.contextId !== targets.contextId;
    if (contextChanged) {
      this.uploadController?.abort();
      this.uploadController = undefined;
      this.activeTaskId = null;
      this.terminalTaskId = null;
      patchClip({ running: null, lastArchive: null, submitting: false, uploading: null });
    }
    patchClip({ targets });
    const latest = targets.tasks?.at(-1);
    if (!latest && (!previous.submitting || contextChanged)) {
      this.activeTaskId = null;
      patchClip({ running: null });
    }
    if (latest && (!previous.submitting || contextChanged)) {
      this.activeTaskId = latest.taskId;
      if (latest.type === "progress")
        patchClip({
          running: {
            taskId: latest.taskId,
            chars: latest.chars,
            target: latest.target ?? "project",
            translated: Boolean(latest.translated),
          },
        });
      else this.onEvent(latest);
    }
  }

  private applyArchive(archive: ClipArchiveRecord): void {
    const current = getState().clip.targets;
    const prev = current?.archives ?? [];
    const nextArchives = [
      archive,
      ...prev.filter(
        item =>
          !(
            item.target === archive.target &&
            item.entityId === archive.entityId &&
            item.containerId === archive.containerId
          )
      ),
    ];
    patchClip({
      lastArchive: archive,
      targets: current ? { ...current, archives: nextArchives } : current,
    });
  }

  async openArchive(params: ClipOpenParams): Promise<void> {
    await this.bridge.rpc(COMPANION_METHODS.clipOpen, {
      ...params,
      contextId: getState().clip.targets?.contextId,
    });
  }
}
