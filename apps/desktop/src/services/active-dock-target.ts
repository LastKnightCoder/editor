/**
 * 右侧辅助栏活跃编辑目标注册表（ContentDock / WhiteboardDock）：
 * - ContentDock 挂载且可见时登记当前伴写文档及「摘入右侧」插入器；
 * - WhiteboardDock 挂载且可见时登记当前伴理白板及「直落右侧白板」落点器；
 * - PDF 浮条订阅本表自适应主按钮，切换/关闭右栏或切换知识库时自动失效，避免串库写入。
 */

import { useEffect, useRef, type DragEvent as ReactDragEvent } from "react";
import { create } from "zustand";
import type { DockContentKind } from "@/features/editor-window/documentDrivers";
import type { Pdf, PdfAnnotation } from "@/types";
import { captureMaterialActionScope, isMaterialActionActive } from "./material-action-scope";
import useSettingStore from "@/stores/useSettingStore";

export interface PdfDockExcerptPayload {
  pdfId: number;
  sourceTitle: string;
  pageNumber: number;
  quote?: string;
  note?: string;
  imageUrl?: string;
  annotationId?: number;
}

export interface EbookDockExcerptPayload {
  bookId: number;
  sourceTitle: string;
  chapterIndex: number;
  chapterTitle: string;
  cfi: string;
  quote?: string;
  note?: string;
  imageUrl?: string;
  annotationId?: number;
}

export interface EbookWhiteboardDropPayload {
  bookId: number;
  sourceTitle: string;
  chapterIndex: number;
  chapterTitle: string;
  cfi: string;
  quote: string;
  note?: string;
  color: string;
  annotationId: number | null;
}

export interface ActiveContentDockTarget {
  kind: "content";
  entityKind: DockContentKind;
  entityId: number;
  title: string;
  databaseName: string;
  insertPdfExcerpt: (payload: PdfDockExcerptPayload) => Promise<boolean> | boolean;
  insertEbookExcerpt?: (payload: EbookDockExcerptPayload) => Promise<boolean> | boolean;
}

export interface ActiveWhiteboardDockTarget {
  kind: "whiteboard";
  whiteboardId: number;
  pageId?: number;
  title: string;
  databaseName: string;
  dropPdfExcerpt: (
    pdf: Pick<Pdf, "id" | "fileName">,
    record: PdfAnnotation,
    sourceTitle: string
  ) => Promise<boolean> | boolean;
  /** 从 PDF 标注或浮条直接拖到右侧白板时写入拖放载荷（只读白板不提供） */
  startPdfExcerptDrag?: (
    pdf: Pick<Pdf, "id" | "fileName">,
    record: PdfAnnotation,
    sourceTitle: string,
    event: DragEvent | ReactDragEvent
  ) => void;
  dropEbookExcerpt?: (payload: EbookWhiteboardDropPayload) => Promise<boolean> | boolean;
}

export type ActiveDockTarget = ActiveContentDockTarget | ActiveWhiteboardDockTarget;

interface ActiveDockTargetState {
  instance: symbol | null;
  target: ActiveDockTarget | null;
}

export const useActiveDockTargetStore = create<ActiveDockTargetState>(() => ({
  instance: null,
  target: null,
}));

const normalizeDb = (name?: string) => (name ? name.replace(/\.db$/, "") : "");

/** 由当前处于栈顶且可见的 ContentDock / WhiteboardDock 调用，卸载或隐藏时自动撤销 */
export function useActiveDockTarget(target: ActiveDockTarget | null, active = true): void {
  const instanceRef = useRef<symbol | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const activeRef = useRef(active);
  activeRef.current = active;
  const guardRef = useRef<((value: ActiveDockTarget) => ActiveDockTarget) | null>(null);

  const targetIdentity = target
    ? target.kind === "content"
      ? `content:${target.entityKind}:${target.entityId}:${target.databaseName}`
      : `whiteboard:${target.whiteboardId}:${target.pageId ?? ""}:${target.databaseName}`
    : "";

  const identityRef = useRef(targetIdentity);
  identityRef.current = targetIdentity;

  useEffect(() => {
    if (!active || !targetRef.current) return;
    const instance = Symbol(targetIdentity);
    instanceRef.current = instance;
    const scope = captureMaterialActionScope({ databaseName: targetRef.current.databaseName });
    const available = () =>
      instanceRef.current === instance &&
      activeRef.current &&
      identityRef.current === targetIdentity &&
      useActiveDockTargetStore.getState().instance === instance &&
      isMaterialActionActive(scope);
    const guard = (value: ActiveDockTarget): ActiveDockTarget =>
      value.kind === "content"
        ? {
            ...value,
            insertPdfExcerpt: payload =>
              available() && targetRef.current?.kind === "content"
                ? targetRef.current.insertPdfExcerpt(payload)
                : false,
            insertEbookExcerpt: payload =>
              available() && targetRef.current?.kind === "content"
                ? (targetRef.current.insertEbookExcerpt?.(payload) ?? false)
                : false,
          }
        : {
            ...value,
            dropPdfExcerpt: (...args) =>
              available() && targetRef.current?.kind === "whiteboard"
                ? targetRef.current.dropPdfExcerpt(...args)
                : false,
            ...(value.startPdfExcerptDrag
              ? {
                  startPdfExcerptDrag: (
                    pdf: Pick<Pdf, "id" | "fileName">,
                    record: PdfAnnotation,
                    sourceTitle: string,
                    event: DragEvent | ReactDragEvent
                  ) => {
                    if (
                      available() &&
                      targetRef.current?.kind === "whiteboard" &&
                      targetRef.current.startPdfExcerptDrag
                    ) {
                      targetRef.current.startPdfExcerptDrag(pdf, record, sourceTitle, event);
                      return;
                    }
                    event.preventDefault();
                  },
                }
              : {}),
            dropEbookExcerpt: payload =>
              available() && targetRef.current?.kind === "whiteboard"
                ? (targetRef.current.dropEbookExcerpt?.(payload) ?? false)
                : false,
          };
    guardRef.current = guard;
    useActiveDockTargetStore.setState({ instance, target: guard(targetRef.current) });
    return () => {
      if (instanceRef.current === instance) instanceRef.current = null;
      useActiveDockTargetStore.setState(state =>
        state.instance === instance ? { instance: null, target: null } : state
      );
    };
  }, [active, targetIdentity]);

  useEffect(() => {
    const instance = instanceRef.current;
    if (!active || !target || !instance) return;
    useActiveDockTargetStore.setState(state =>
      state.instance === instance && guardRef.current
        ? { instance, target: guardRef.current(target) }
        : state
    );
  }, [active, target]);
}

export function getActiveDockTarget(databaseName?: string): ActiveDockTarget | null {
  const target = useActiveDockTargetStore.getState().target;
  if (!target) return null;
  if (databaseName && normalizeDb(target.databaseName) !== normalizeDb(databaseName)) {
    return null;
  }
  return target;
}

/** 订阅当前知识库下的活跃右栏编辑目标 */
export function useCurrentDockTarget(): ActiveDockTarget | null {
  const target = useActiveDockTargetStore(state => state.target);
  const activeDatabase = useSettingStore(state => state.setting.database.active);
  if (!target) return null;
  if (normalizeDb(target.databaseName) !== normalizeDb(activeDatabase)) return null;
  return target;
}
