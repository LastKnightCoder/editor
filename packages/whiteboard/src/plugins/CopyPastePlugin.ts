import { menuText } from "../menu-i18n";
import { whiteboardT } from "../i18n-runtime";
import { toast } from "@tau/ui";
import { embeddedTextOptions, type TextExtensionOptions } from "../extensions/text";
import { WhiteboardValidationError } from "../extensions/validation";
import {
  Board,
  BoardElement,
  IBoardPlugin,
  Operation,
  ContextMenuContext,
  PluginContextMenuItem,
} from "../types";
import {
  BoardUtil,
  PathUtil,
  buildClipboardPayload,
  getElementGroupId,
  writeClipboardPayload,
  deleteBoardElements,
  RichTextUtil,
  isLockedOnBoard,
} from "../utils";
import { SelectTransforms, ViewPortTransforms } from "../transforms";

import { v4 as getUuid } from "uuid";
import React from "react";
import { Copy } from "lucide-react";
import { buildEditMenu } from "./editMenu";
import {
  getDuplicateAnchor,
  getDuplicateTargets,
  shiftDuplicateTransfer,
  translateDuplicateElements,
} from "../utils/ElementDuplicateUtil";
import { buildCopyInsertion, type ElementDropDestination } from "../utils/ElementDropUtil";
import { isMarkdownLikeText } from "@tau/markdown";

import { Descendant } from "slate";

const DUPLICATE_OFFSET = 16;
/** 菜单与快捷键各持一个插件实例，上一次创建副本的记录按画布共享 */
const lastDuplicates = new WeakMap<Board, { sources: string[]; copies: string[] }>();

export class CopyPastePlugin implements IBoardPlugin {
  name = "copy-paste";

  constructor(private readonly text: TextExtensionOptions = embeddedTextOptions) {
    this.onCopy = this.onCopy.bind(this);
    this.onCut = this.onCut.bind(this);
    this.onPaste = this.onPaste.bind(this);
  }

  /**
   * 递归收集容器的所有子元素ID
   */
  private collectAllChildIds(element: BoardElement): Set<string> {
    const childIds = new Set<string>();

    const traverse = (el: BoardElement) => {
      if (el.children && el.children.length > 0) {
        el.children.forEach((child: BoardElement) => {
          childIds.add(child.id);
          // 递归遍历子元素
          traverse(child);
        });
      }
    };

    traverse(element);
    return childIds;
  }

  /**
   * 过滤掉容器内的元素，避免重复复制
   * 如果同时选中了容器和其内部元素，只保留容器
   */
  private filterContainerChildren(board: Board, elements: BoardElement[]): BoardElement[] {
    if (elements.length <= 1) return elements;

    const capService = board.capabilityService;

    // 找到所有带子元素的容器（如 frame）
    const containers = elements.filter(
      el => el.children?.length || capService.shouldMoveWithChildren(el)
    );

    // 收集所有容器的所有子元素ID（包括嵌套的）
    const allChildIds = new Set<string>();
    containers.forEach(container => {
      const childIds = this.collectAllChildIds(container);
      childIds.forEach(id => allChildIds.add(id));
    });

    // 从元素列表中移除所有容器的子元素
    const filteredElements = elements.filter(el => !allChildIds.has(el.id));

    return filteredElements;
  }

  private collectReferencedContentIds(elements: BoardElement[]): Map<number, number> {
    const counts = new Map<number, number>();

    const visit = (element: BoardElement) => {
      const contentId = (element as { contentId?: unknown }).contentId;
      if (typeof contentId === "number" && contentId > 0) {
        counts.set(contentId, (counts.get(contentId) || 0) + 1);
      }
      if (Array.isArray(element.children)) {
        element.children.forEach(visit);
      }
    };

    elements.forEach(visit);
    return counts;
  }

  private syncPastedContentRefs(elements: BoardElement[]) {
    const counts = this.collectReferencedContentIds(elements);
    counts.forEach((count, contentId) => {
      for (let index = 0; index < count; index += 1) {
        void this.text.retain?.(contentId).catch(error => {
          console.error("Failed to increment pasted content ref count:", error);
        });
      }
    });
  }

  getContextMenu(context: ContextMenuContext): PluginContextMenuItem[] {
    const { targetElements, board } = context;
    const items = buildEditMenu(context, {
      copy: (target, elements) => {
        const filteredElements = this.filterContainerChildren(target, [...elements]);
        const payload = buildClipboardPayload(target, filteredElements);
        if (!payload) return;
        const text = target.capabilityService.getClipboardText(filteredElements);
        void writeClipboardPayload(payload, text).then(success => {
          if (!success) console.warn("复制到剪贴板失败");
        });
      },
      cut: (target, elements) => {
        void this.cutElements(target, elements).catch(error => {
          console.error("剪切失败", error);
        });
      },
      paste: target => {
        void this.pasteFromSystemClipboard(target).catch(error => {
          console.error("读取剪贴板失败", error);
        });
      },
      remove: (target, elements) => {
        // 过滤掉容器内的元素，避免重复删除；锁定元素保留
        const filteredElements = this.filterContainerChildren(
          target,
          elements.filter(element => !isLockedOnBoard(target, element))
        );
        if (!deleteBoardElements(target, filteredElements)) return;
        const targetIds = new Set(filteredElements.map(element => element.id));
        SelectTransforms.updateSelectArea(target, {
          selectArea: null,
          selectedElements: target.selection.selectedElements.filter(
            element => !targetIds.has(element.id)
          ),
        });
      },
    });

    if (
      targetElements.length &&
      board.document?.pages &&
      board.document.moveToPage &&
      !board.readonly
    ) {
      items.push({
        key: "move-to-page",
        ...menuText(board, "menus.clipboard.movePage"),
        icon: React.createElement(Copy, { size: 14 }),
        section: "structure",
        priority: 42,
        onSelect: () => {},
        children: board.document.pages().map(page => {
          const title = page.title;
          return {
            key: `move-page-${page.id}`,
            ...(title ? { label: title } : menuText(board, "menus.clipboard.untitledPage")),
            priority: 0,
            onSelect: () =>
              board.document?.moveToPage?.(
                this.filterContainerChildren(board, targetElements).map(element => element.id),
                page.id
              ),
          };
        }),
      });
    }
    return items;
  }

  onCopy(e: ClipboardEvent, board: Board) {
    this.copyElements(e, board, board.selection.selectedElements);
  }

  private copyElements(e: ClipboardEvent, board: Board, elements: readonly BoardElement[]) {
    if (elements.length === 0) return;

    // 过滤掉容器内的元素
    const filteredElements = this.filterContainerChildren(board, [...elements]);

    const payload = buildClipboardPayload(board, filteredElements);
    if (!payload) return;

    e.clipboardData?.setData("application/json", payload);
    e.clipboardData?.setData(
      "text/plain",
      board.capabilityService.getClipboardText(filteredElements) ?? payload
    );
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  onCut(e: ClipboardEvent, board: Board) {
    // 锁定元素不剪切，留在原地与选区里
    const kept = board.selection.selectedElements.filter(element =>
      isLockedOnBoard(board, element)
    );
    const selectedElements = board.selection.selectedElements.filter(
      element => !isLockedOnBoard(board, element)
    );
    if (selectedElements.length === 0) return;

    // 过滤掉容器内的元素，避免重复删除
    const filteredElements = this.filterContainerChildren(board, selectedElements);

    // 创建删除操作，现在不需要预先计算路径了，apply 方法会自动处理路径转换
    const ops: Operation[] = [];
    for (const element of filteredElements) {
      const path = PathUtil.getPathByElement(board, element);
      if (path) {
        ops.push({
          type: "remove_node",
          path,
          node: element,
        });
      }
    }

    if (board.document) this.copyElements(e, board, selectedElements);
    board.apply(ops);
    if (!board.document) this.copyElements(e, board, selectedElements);
    SelectTransforms.updateSelectArea(board, {
      selectArea: null,
      selectedElements: kept,
    });
  }

  onPaste(e: ClipboardEvent, board: Board) {
    const applicationJson = e.clipboardData?.getData("application/json");
    const textPlain = e.clipboardData?.getData("text/plain");
    const payloadCandidates = Array.from(
      new Set(
        [applicationJson, textPlain].filter(
          (value): value is string => typeof value === "string" && value.length > 0
        )
      )
    );

    if (payloadCandidates.some(value => value.length > 32 * 1024 * 1024)) {
      toast.error(whiteboardT(board, "menus.clipboard.budget"));
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (this.tryPasteInto(board, payloadCandidates, textPlain)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    for (const candidate of payloadCandidates) {
      if (this.tryPasteWhiteboardPayload(candidate, e, board)) {
        return;
      }
    }

    this.tryPasteTextAsRichText(e, board);
  }

  /** 只选中一个元素且没在编辑文字时，先问该类型能否把剪贴板内容收进去（如导图节点挂子节点） */
  private tryPasteInto(board: Board, candidates: string[], text?: string): boolean {
    const selected = board.selection.selectedElements;
    if (selected.length !== 1 || board.isEditingElements.length > 0) return false;
    const target = selected[0];
    if (isLockedOnBoard(board, target)) return false;
    const pasteInto = board.capabilityService.getClipboardCapability(target.type).pasteInto;
    if (!pasteInto) return false;
    const payloads = candidates.flatMap(candidate => {
      try {
        return [JSON.parse(candidate) as unknown];
      } catch {
        return [];
      }
    });
    try {
      return pasteInto(board, target, { payloads, text });
    } catch (error) {
      if (error instanceof WhiteboardValidationError) {
        console.error(`粘贴的内容数据不合规，已放弃：${error.message}`);
        return true;
      }
      throw error;
    }
  }

  private tryPasteWhiteboardPayload(data: string, e: ClipboardEvent, board: Board): boolean {
    let dataObj: { source?: string; format?: string; elements?: BoardElement[] } | null = null;
    try {
      dataObj = JSON.parse(data);
    } catch (_error) {
      return false;
    }

    if (dataObj?.format === "whiteboard-transfer-v1") {
      console.info("[whiteboard-edit] 粘贴白板内容");
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!board.document?.importTransfer) {
        toast.error(whiteboardT(board, "menus.clipboard.requireDocument"));
        return true;
      }
      void board.document
        .importTransfer(dataObj as unknown as import("@tau/collaboration").WhiteboardTransfer)
        .catch(error =>
          toast.error(
            error instanceof Error
              ? error.message
              : whiteboardT(board, "menus.clipboard.importFailed")
          )
        );
      return true;
    }
    if (dataObj?.source !== "editor-white-board") {
      return false;
    }

    // 获取粘贴板的元素
    const elements: BoardElement[] = Array.isArray(dataObj.elements) ? dataObj.elements : [];
    if (elements.length === 0) {
      return false;
    }
    try {
      this.insertElements(board, elements);
    } catch (error) {
      // 剪贴板可能携带第三方元素，数据不合规时放弃本次粘贴（不落入文本粘贴兜底）
      if (error instanceof WhiteboardValidationError) {
        console.error(`粘贴的白板元素数据不合规，已放弃：${error.message}`);
        e.preventDefault();
        e.stopImmediatePropagation();
        return true;
      }
      throw error;
    }
    ViewPortTransforms.centerElementsIfNotInViewPort(board, elements);

    e.preventDefault();
    e.stopImmediatePropagation();
    return true;
  }

  /** 值模式插入：换新 id 与组 id，插到顶层末尾并选中；返回插入后的元素 */
  private insertElements(
    board: Board,
    elements: BoardElement[],
    destinations: readonly ElementDropDestination[] = []
  ): BoardElement[] {
    const idMaps = new Map<string, string>();
    this.collectAllIds(elements, idMaps);
    elements.forEach(element => {
      this.updateElementIds(element, idMaps);
    });

    const groupIdMaps = new Map<string, string>();
    this.collectGroupIds(elements, groupIdMaps);
    elements.forEach(element => {
      this.updateGroupIds(element, groupIdMaps);
    });

    const placements = destinations.map(destination => ({
      ...destination,
      elementIds: destination.elementIds.flatMap(id => {
        const mapped = idMaps.get(id);
        return mapped ? [mapped] : [];
      }),
    }));
    const ops = buildCopyInsertion(board, elements, placements);
    ops.push({
      type: "set_selection",
      properties: board.selection,
      newProperties: {
        selectedElements: elements,
        selectArea: null,
      },
    });
    board.apply(ops);
    if (!board.document) this.syncPastedContentRefs(elements);
    return elements;
  }

  /** 菜单里的剪切：没有原生剪贴板事件，写系统剪贴板后删除；锁定元素跳过 */
  async cutElements(board: Board, elements: readonly BoardElement[]): Promise<void> {
    const targets = this.filterContainerChildren(
      board,
      elements.filter(element => !isLockedOnBoard(board, element))
    );
    const valid = board.captureSubmission();
    const children = board.children,
      selection = board.selection;
    if (!valid()) return;
    const payload = buildClipboardPayload(board, targets);
    if (!payload) return;
    const copied = await writeClipboardPayload(
      payload,
      board.capabilityService.getClipboardText(targets)
    );
    if (!copied || !valid() || board.children !== children || board.selection !== selection) return;
    const latest = targets.flatMap(element => {
      const node = BoardUtil.getElementById(board, element.id);
      return node && !isLockedOnBoard(board, node) ? [node] : [];
    });
    if (latest.length !== targets.length || !deleteBoardElements(board, latest)) return;
    const removedIds = new Set(latest.map(element => element.id));
    SelectTransforms.updateSelectArea(board, {
      selectArea: null,
      selectedElements: selection.selectedElements.filter(element => !removedIds.has(element.id)),
    });
  }

  /** 系统剪贴板也进入完整的 ingest 链，保留白板结构与媒体类型。 */
  async pasteFromSystemClipboard(board: Board): Promise<void> {
    const valid = board.captureSubmission();
    const selection = board.selection,
      children = board.children;
    if (!valid()) return;
    const data = new DataTransfer();
    if (navigator.clipboard.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type === "application/json" || type.startsWith("text/"))
            data.setData(type, await blob.text());
          else data.items.add(new File([blob], "clipboard", { type }));
        }
      }
    } else {
      data.setData("text/plain", await navigator.clipboard.readText());
    }
    if (!valid() || board.selection !== selection || board.children !== children) return;
    board.onPaste(new ClipboardEvent("paste", { clipboardData: data, cancelable: true }));
  }

  /** 导图有自己的 ⌘D（复制分支），通用创建副本不处理 */
  canDuplicate(board: Board, elements: BoardElement[]): boolean {
    return (
      !board.readonly &&
      elements.length > 0 &&
      !elements.some(element => element.type === "mind-node") &&
      board.captureSubmission()() &&
      getDuplicateTargets(board, elements).length > 0
    );
  }

  /**
   * 创建副本：默认右下偏移 16px；副本被挪动后再次创建，沿用这次的位移；
   * 传入 offset 时按给定位移放置（Alt 拖出副本）。
   * 文档模式经 transfer 导入，位移在导入前写进包里，整次创建是一步撤销。
   */
  async duplicate(
    board: Board,
    elements: BoardElement[],
    offset?: readonly [number, number],
    destinations: readonly ElementDropDestination[] = []
  ): Promise<void> {
    if (!this.canDuplicate(board, elements)) return;
    const targets = getDuplicateTargets(board, elements);
    if (!targets.length) return;
    if (destinations.some(destination => !BoardUtil.getElementById(board, destination.containerId)))
      return;
    const prepared = targets.map(element => {
      const parent = BoardUtil.getParent(board, element);
      const placement = destinations.find(destination =>
        destination.elementIds.includes(element.id)
      );
      const container = placement && BoardUtil.getElementById(board, placement.containerId);
      return parent && parent.id !== container?.id
        ? board.capabilityService.releaseContainedElement(parent, element)
        : element;
    });
    const [dx, dy] = offset ?? this.duplicateOffset(board, targets);
    let copies: BoardElement[];
    if (board.document?.exportTransfer && board.document.importTransfer) {
      const bundle = board.document.exportTransfer(targets.map(element => element.id));
      // 有序容器的渲染坐标由布局派生，导出包中的原始几何不能直接作为拖动副本的起点。
      bundle.pages = bundle.pages.map(page => ({
        ...page,
        elements: page.elements.map(node => {
          const source = targets.find(element => element.id === node.id);
          return source && [source.x, source.y, source.width, source.height].every(Number.isFinite)
            ? {
                ...node,
                geometry: {
                  ...node.geometry,
                  x: source.x,
                  y: source.y,
                  width: source.width,
                  height: source.height,
                },
              }
            : node;
        }),
      }));
      shiftDuplicateTransfer(board, bundle, dx, dy);
      bundle.pages = bundle.pages.map(page => ({
        ...page,
        elements: page.elements.map(node => {
          const released = prepared.find(element => element.id === node.id);
          return released && released !== targets.find(element => element.id === node.id)
            ? {
                ...node,
                data: {
                  ...node.data,
                  resizable: true,
                  autoHeight: false,
                  ...(Object.hasOwn(released, "maxWidth") ? { maxWidth: released.maxWidth } : {}),
                  ...(Object.hasOwn(released, "maxHeight")
                    ? { maxHeight: released.maxHeight }
                    : {}),
                  ...(Object.hasOwn(released, "resized") ? { resized: released.resized } : {}),
                },
              }
            : node;
        }),
      }));
      bundle.presentations = [];
      try {
        await board.document.importTransfer(bundle, false, destinations);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : whiteboardT(board, "menus.clipboard.importFailed")
        );
        return;
      }
      copies = [...board.selection.selectedElements];
    } else {
      copies = this.insertElements(
        board,
        translateDuplicateElements(board, prepared, dx, dy),
        destinations
      );
    }
    lastDuplicates.set(board, {
      sources: targets.map(element => element.id),
      copies: copies.map(element => element.id),
    });
  }

  private duplicateOffset(board: Board, targets: BoardElement[]): [number, number] {
    const last = lastDuplicates.get(board);
    const ids = targets.map(element => element.id);
    if (last && last.copies.length === ids.length && last.copies.every(id => ids.includes(id))) {
      const sources = last.sources.flatMap(id => {
        const node = BoardUtil.getElementById(board, id);
        return node ? [node] : [];
      });
      const from = sources.length === last.sources.length && getDuplicateAnchor(board, sources);
      const to = getDuplicateAnchor(board, targets);
      if (from && to) return [to.x - from.x, to.y - from.y];
    }
    return [DUPLICATE_OFFSET, DUPLICATE_OFFSET];
  }

  private tryPasteTextAsRichText(e: ClipboardEvent, board: Board): boolean {
    if (board.isEditingElements.length > 0) return false;
    if (this.isEditableEventTarget(e.target)) return false;
    if (this.hasMediaClipboardItems(e)) return false;

    const text = e.clipboardData?.getData("text/plain");
    if (!text || text.trim().length === 0) return false;

    const content =
      isMarkdownLikeText(text) && this.text.importMarkdown
        ? this.text.importMarkdown(text)
        : this.buildPlainTextContent(text);

    const { minX, minY, width, height } = board.viewPort;
    const pastedRichTextMaxWidth = 420;
    const element: BoardElement = {
      id: getUuid(),
      type: "richtext",
      x: minX + width / 2 - pastedRichTextMaxWidth / 2,
      y: minY + height / 2,
      width: pastedRichTextMaxWidth,
      height: 42,
      maxWidth: pastedRichTextMaxWidth,
      maxHeight: 1000,
      readonly: false,
      resized: false,
      autoHeight: true,
      content: content.length > 0 ? content : this.buildPlainTextContent(""),
      autoFocus: true,
      ...RichTextUtil.load(),
    };

    board.apply([
      {
        type: "insert_node",
        path: [board.children.length],
        node: element,
      },
      {
        type: "set_selection",
        properties: board.selection,
        newProperties: {
          selectedElements: [element],
          selectArea: null,
        },
      },
    ]);

    e.preventDefault();
    e.stopImmediatePropagation();
    return true;
  }

  private hasMediaClipboardItems(e: ClipboardEvent): boolean {
    const items = e.clipboardData?.items;
    if (!items) return false;

    for (let i = 0; i < items.length; i++) {
      const type = items[i].type;
      if (type.startsWith("image/") || type.startsWith("video/") || type.startsWith("audio/")) {
        return true;
      }
    }
    return false;
  }

  private isEditableEventTarget(target: EventTarget | null): boolean {
    const element =
      target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    if (!element) return false;

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return true;
    }

    return Boolean(
      (element instanceof HTMLElement && element.isContentEditable) ||
      element.closest('[contenteditable="true"]') ||
      element.closest("[data-slate-editor]") ||
      element.closest("input") ||
      element.closest("textarea")
    );
  }

  private buildPlainTextContent(text: string): Descendant[] {
    const lines = text.split(/\r?\n/);
    if (lines.length === 0) {
      return [this.createEmptyParagraph()];
    }

    return lines.map(line => ({
      type: "paragraph",
      children: [
        {
          type: "formatted",
          text: line,
        },
      ],
    })) as Descendant[];
  }

  private createEmptyParagraph(): Descendant {
    return {
      type: "paragraph",
      children: [
        {
          type: "formatted",
          text: "",
        },
      ],
    } as Descendant;
  }

  /**
   * 递归收集所有元素的ID，包括children中的元素
   */
  private collectAllIds(elements: BoardElement[], idMaps: Map<string, string>) {
    for (const element of elements) {
      // 为当前元素生成新ID
      const newId = getUuid();
      idMaps.set(element.id, newId);
      element.id = newId;

      // 递归处理children
      if (element.children && element.children.length > 0) {
        this.collectAllIds(element.children, idMaps);
      }
    }
  }

  /**
   * 递归更新元素及其children的所有ID引用
   */
  private updateElementIds(element: BoardElement, idMaps: Map<string, string>): BoardElement {
    // 更新当前元素的ID
    const updatedElement = { ...element };
    updatedElement.id = idMaps.get(element.id) || element.id;

    // 处理元素的 bindId 引用 (如 arrow 的 source/target)
    // 使用属性检查而非类型检查,支持任何具有绑定关系的元素类型
    if (updatedElement.source?.bindId) {
      updatedElement.source.bindId =
        idMaps.get(updatedElement.source.bindId) || updatedElement.source.bindId;
    }
    if (updatedElement.target?.bindId) {
      updatedElement.target.bindId =
        idMaps.get(updatedElement.target.bindId) || updatedElement.target.bindId;
    }

    // 导图概要与外框按 id 指向兄弟节点，原地改写（与 source/target 一致）
    const ranges = [updatedElement.summaryRange, ...(updatedElement.boundaries ?? [])] as Array<
      { id?: string; startId: string; endId: string } | undefined
    >;
    for (const range of ranges) {
      if (!range) continue;
      range.startId = idMaps.get(range.startId) || range.startId;
      range.endId = idMaps.get(range.endId) || range.endId;
      if (range.id) range.id = getUuid();
    }

    // 递归处理children
    if (updatedElement.children && updatedElement.children.length > 0) {
      updatedElement.children = updatedElement.children.map(child =>
        this.updateElementIds(child, idMaps)
      );
    }

    return updatedElement;
  }

  private collectGroupIds(elements: BoardElement[], groupIdMaps: Map<string, string>) {
    for (const element of elements) {
      const groupId = getElementGroupId(element);
      if (groupId && !groupIdMaps.has(groupId)) {
        groupIdMaps.set(groupId, getUuid());
      }

      if (element.children && element.children.length > 0) {
        this.collectGroupIds(element.children, groupIdMaps);
      }
    }
  }

  private updateGroupIds(element: BoardElement, groupIdMaps: Map<string, string>) {
    const groupId = getElementGroupId(element);
    if (groupId) {
      element.groupId = groupIdMaps.get(groupId) || groupId;
    }

    if (element.children && element.children.length > 0) {
      element.children.forEach(child => this.updateGroupIds(child, groupIdMaps));
    }
  }
}
