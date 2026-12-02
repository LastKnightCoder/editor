/**
 * 侧边栏无模式直接拖拽排序（Pointer Events + 快照几何 + 纯 transform 实时让位）。
 *
 * 设计要点：
 * - 不走 HTML5 拖放 API，避免与插件子项 onDrop 冲突及 Electron 原生拖放丢事件；
 * - 拖拽启动后先由 React 折叠展开的子项，再在 useLayoutEffect 里拍静态坐标快照，
 *   后续命中比对全程只读不可变快照，不增删 DOM，邻居以 translate3d 平滑让位，零回流、零抖动；
 * - 仅展开态生效；支持同组内条目排序与分组排序，支持边缘自动滚动与 Esc 取消。
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";

const DRAG_THRESHOLD = 6;
const AUTO_SCROLL_EDGE = 44;
const AUTO_SCROLL_MAX = 9;
const SHIFT_TRANSITION = "transform 190ms cubic-bezier(0.22, 1, 0.36, 1)";

export interface SidebarDragState {
  kind: "item" | "group";
  id: string;
  groupId?: string;
}

interface SlotGeometry {
  id: string;
  el: HTMLElement;
  top: number;
  bottom: number;
  mid: number;
  height: number;
  span: number;
}

interface DragSession {
  kind: "item" | "group";
  id: string;
  groupId?: string;
  pointerId: number;
  startX: number;
  startY: number;
  lastClientX: number;
  lastClientY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  sourceTop: number;
  layoutOffsetY: number;
  bodyStyle: { cursor: string; userSelect: string } | null;
  moved: boolean;
  sourceEl: HTMLElement;
  ghost: HTMLElement | null;
  slots: SlotGeometry[];
  dragIdx: number;
  targetIdx: number;
  slotShift: number;
  autoScrollFrame: number;
  detach(): void;
}

function escapeAttr(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

function createGhostFrom(sourceEl: HTMLElement, kind: "item" | "group"): HTMLElement {
  const rect = sourceEl.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  ghost.className =
    "bg-surface border-line-1 text-ink-1 shadow-float pointer-events-none fixed top-0 left-0 z-50 flex items-center rounded-[10px] border";
  ghost.style.width = `${Math.round(rect.width)}px`;

  const clone = sourceEl.cloneNode(true) as HTMLElement;
  clone.removeAttribute("style");
  clone.style.pointerEvents = "none";
  if (kind === "item") {
    clone.className =
      "text-tau-body text-ink-1 flex h-[calc(1.65em+8px)] w-full items-center gap-2.5 px-2.5 text-left font-medium";
  } else {
    clone.className =
      "text-tau-tiny text-ink-1 flex w-full items-center gap-1 px-2.5 py-1.5 font-medium";
  }
  ghost.append(clone);
  (sourceEl.closest(".app") ?? document.body).append(ghost);
  return ghost;
}

export function useSidebarReorder({
  scrollEl,
  disabled,
  onReorderItem,
  onReorderGroup,
}: {
  scrollEl: HTMLDivElement | null;
  disabled: boolean;
  onReorderItem(groupId: string, visibleKeys: string[], fromIndex: number, toIndex: number): void;
  onReorderGroup(visibleGroupIds: string[], fromIndex: number, toIndex: number): void;
}) {
  const [activeDrag, setActiveDrag] = useState<SidebarDragState | null>(null);
  const sessionRef = useRef<DragSession | null>(null);
  const suppressedPointerRef = useRef<number | null>(null);
  const scrollAnchorRef = useRef<(SidebarDragState & { top: number }) | null>(null);
  const scrollElRef = useRef(scrollEl);
  scrollElRef.current = scrollEl;
  const callbacksRef = useRef({ onReorderItem, onReorderGroup });
  callbacksRef.current = { onReorderItem, onReorderGroup };

  const applyShifts = useCallback((session: DragSession) => {
    const { slots, dragIdx, targetIdx } = session;
    if (dragIdx < 0 || dragIdx >= slots.length) return;
    const dragSpan = slots[dragIdx].span;

    let slotShift = 0;
    if (targetIdx > dragIdx) {
      for (let index = dragIdx + 1; index <= targetIdx; index++) {
        slotShift += slots[index].span;
      }
    } else if (targetIdx < dragIdx) {
      for (let index = targetIdx; index < dragIdx; index++) {
        slotShift -= slots[index].span;
      }
    }

    session.slotShift = slotShift;
    slots.forEach((slot, index) => {
      let y = 0;
      if (index === dragIdx) {
        y = slotShift;
      } else if (targetIdx > dragIdx && index > dragIdx && index <= targetIdx) {
        y = -dragSpan;
      } else if (targetIdx < dragIdx && index >= targetIdx && index < dragIdx) {
        y = dragSpan;
      }
      slot.el.style.transform = y === 0 ? "" : `translate3d(0, ${y}px, 0)`;
    });
  }, []);

  const updateDrag = useCallback(
    (session: DragSession) => {
      if (session.ghost) {
        const dx = (session.lastClientX - session.startX) * 0.18;
        const left = session.startX - session.grabOffsetX + dx;
        const top = session.lastClientY - session.grabOffsetY;
        session.ghost.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
      }

      const listEl = scrollElRef.current;
      const { slots, dragIdx } = session;
      if (!listEl || dragIdx < 0 || slots.length <= 1) return;

      const listRect = listEl.getBoundingClientRect();
      const pointerY =
        session.lastClientY - listRect.top + listEl.scrollTop + session.layoutOffsetY;
      const dragged = slots[dragIdx];
      // 分组拖拽拖的是顶部标题，直接用指针 Y 比对；条目行高固定，用条目中心 Y 比对
      const probeY =
        session.kind === "group" ? pointerY : pointerY - session.grabOffsetY + dragged.height / 2;

      let nextIdx = dragIdx;
      if (probeY < dragged.mid) {
        for (let index = dragIdx - 1; index >= 0; index--) {
          if (probeY < slots[index].mid) nextIdx = index;
          else break;
        }
      }
      if (nextIdx === dragIdx && probeY > dragged.top) {
        for (let index = dragIdx + 1; index < slots.length; index++) {
          if (probeY > slots[index].mid) nextIdx = index;
          else break;
        }
      }

      if (nextIdx === session.targetIdx) return;
      session.targetIdx = nextIdx;
      applyShifts(session);
    },
    [applyShifts]
  );

  const cleanupSession = useCallback((session: DragSession | null, commit = false) => {
    if (!session) return;
    const listEl = scrollElRef.current;
    const slot = session.slots[session.dragIdx];
    if (listEl && slot) {
      scrollAnchorRef.current = {
        kind: session.kind,
        id: session.id,
        groupId: session.groupId,
        top:
          listEl.getBoundingClientRect().top +
          slot.top +
          (commit ? session.slotShift : 0) -
          listEl.scrollTop,
      };
    }
    session.detach();
    if (session.sourceEl.hasPointerCapture?.(session.pointerId)) {
      session.sourceEl.releasePointerCapture(session.pointerId);
    }
    cancelAnimationFrame(session.autoScrollFrame);
    session.ghost?.remove();
    session.ghost = null;
    for (const slot of session.slots) {
      slot.el.style.transform = "";
      slot.el.style.transition = "";
      slot.el.style.willChange = "";
    }
    session.slots = [];
    if (session.bodyStyle) {
      document.body.style.cursor = session.bodyStyle.cursor;
      document.body.style.userSelect = session.bodyStyle.userSelect;
    }
  }, []);

  const cancel = useCallback(
    (preserveClick = true) => {
      const session = sessionRef.current;
      if (!session) return;
      if (!preserveClick) suppressedPointerRef.current = null;
      sessionRef.current = null;
      cleanupSession(session);
      setActiveDrag(null);
    },
    [cleanupSession]
  );

  useEffect(() => {
    const onPointerDown = () => {
      if (!sessionRef.current) suppressedPointerRef.current = null;
    };
    const onClick = (event: MouseEvent) => {
      if (!("pointerId" in event) || event.pointerId !== suppressedPointerRef.current) return;
      suppressedPointerRef.current = null;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onClick, true);
    };
  }, []);

  // 侧栏收起或组件卸载时终止进行中的拖拽
  useEffect(() => {
    if (disabled && sessionRef.current) cancel();
  }, [cancel, disabled]);

  useEffect(
    () => () => {
      cleanupSession(sessionRef.current);
      sessionRef.current = null;
      scrollAnchorRef.current = null;
    },
    [cleanupSession]
  );

  // activeDrag 生效并折叠完子项后，在绘制前拍下静态布局快照，确保后续计算零回流、零抖动
  useLayoutEffect(() => {
    const session = sessionRef.current;
    const listEl = scrollElRef.current;
    if (!activeDrag) {
      const anchor = scrollAnchorRef.current;
      scrollAnchorRef.current = null;
      if (anchor && listEl) {
        const selector =
          anchor.kind === "group"
            ? `[data-sidebar-group="${escapeAttr(anchor.id)}"]`
            : `[data-sidebar-group="${escapeAttr(anchor.groupId ?? "")}"] [data-sidebar-item="${escapeAttr(anchor.id)}"]`;
        const el = listEl.querySelector<HTMLElement>(selector);
        if (el) listEl.scrollTop += el.getBoundingClientRect().top - anchor.top;
      }
      return;
    }
    if (!session || !session.moved || !listEl) return;

    // 折叠子项可能夹紧 scrollTop；尽量保住源行位置，剩余位移只补偿命中坐标。
    const sourceTop = session.sourceEl.getBoundingClientRect().top;
    listEl.scrollTop += sourceTop - session.sourceTop;
    session.layoutOffsetY = session.sourceEl.getBoundingClientRect().top - session.sourceTop;
    const listRect = listEl.getBoundingClientRect();
    let nodes: HTMLElement[];
    if (session.kind === "item" && session.groupId) {
      const groupEl = listEl.querySelector<HTMLElement>(
        `[data-sidebar-group="${escapeAttr(session.groupId)}"]`
      );
      nodes = [...(groupEl?.querySelectorAll<HTMLElement>("[data-sidebar-item]") ?? [])];
    } else {
      nodes = [...listEl.querySelectorAll<HTMLElement>("[data-sidebar-group]")];
    }

    const rawRects = nodes.map(el => {
      const rect = el.getBoundingClientRect();
      return {
        id: (session.kind === "item" ? el.dataset.sidebarItem : el.dataset.sidebarGroup) ?? "",
        el,
        top: rect.top - listRect.top + listEl.scrollTop,
        height: rect.height,
      };
    });

    const gap =
      rawRects.length >= 2
        ? Math.max(0, Math.round(rawRects[1].top - (rawRects[0].top + rawRects[0].height)))
        : session.kind === "group"
          ? 12
          : 2;

    session.slots = rawRects.map(item => ({
      id: item.id,
      el: item.el,
      top: item.top,
      bottom: item.top + item.height,
      mid: item.top + item.height / 2,
      height: item.height,
      span: item.height + gap,
    }));
    session.dragIdx = session.slots.findIndex(slot => slot.id === session.id);
    session.targetIdx = session.dragIdx;

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    for (const slot of session.slots) {
      slot.el.style.willChange = "transform";
      slot.el.style.transition = reduced ? "none" : SHIFT_TRANSITION;
    }

    updateDrag(session);

    const tickScroll = () => {
      if (sessionRef.current !== session || !scrollElRef.current) return;
      const lr = scrollElRef.current.getBoundingClientRect();
      let delta = 0;
      if (session.lastClientY < lr.top + AUTO_SCROLL_EDGE) {
        delta = -Math.ceil(
          ((lr.top + AUTO_SCROLL_EDGE - session.lastClientY) / AUTO_SCROLL_EDGE) * AUTO_SCROLL_MAX
        );
      } else if (session.lastClientY > lr.bottom - AUTO_SCROLL_EDGE) {
        delta = Math.ceil(
          ((session.lastClientY - (lr.bottom - AUTO_SCROLL_EDGE)) / AUTO_SCROLL_EDGE) *
            AUTO_SCROLL_MAX
        );
      }
      if (delta !== 0) {
        const before = scrollElRef.current.scrollTop;
        scrollElRef.current.scrollTop += delta;
        if (scrollElRef.current.scrollTop !== before) updateDrag(session);
      }
      session.autoScrollFrame = requestAnimationFrame(tickScroll);
    };
    session.autoScrollFrame = requestAnimationFrame(tickScroll);
  }, [activeDrag, updateDrag]);

  const startDrag = useCallback(
    (payload: SidebarDragState) => (event: PointerEvent<HTMLElement>) => {
      if (disabled || event.button !== 0 || event.isPrimary === false || sessionRef.current) return;
      const target = event.target as Element | null;
      if (target?.closest("[data-sidebar-children], [role='group']")) return;

      const sourceEl = event.currentTarget;
      const startRect = sourceEl.getBoundingClientRect();
      const grabOffsetX = Math.max(
        8,
        Math.min(startRect.width - 8, event.clientX - startRect.left)
      );
      const grabOffsetY = Math.max(
        6,
        Math.min(startRect.height - 6, event.clientY - startRect.top)
      );

      const move = (next: globalThis.PointerEvent) => {
        if (next.pointerId !== session.pointerId) return;
        if (next.buttons === 0) {
          cancel(false);
          return;
        }
        session.lastClientX = next.clientX;
        session.lastClientY = next.clientY;
        if (!session.moved) {
          if (
            Math.hypot(next.clientX - session.startX, next.clientY - session.startY) <
            DRAG_THRESHOLD
          )
            return;
          session.moved = true;
          suppressedPointerRef.current = session.pointerId;
          session.sourceTop = session.sourceEl.getBoundingClientRect().top;
          session.bodyStyle = {
            cursor: document.body.style.cursor,
            userSelect: document.body.style.userSelect,
          };
          session.sourceEl.setPointerCapture?.(session.pointerId);
          document.body.style.cursor = "grabbing";
          document.body.style.userSelect = "none";
          session.ghost = createGhostFrom(session.sourceEl, session.kind);
          const left = session.startX - session.grabOffsetX;
          const top = session.lastClientY - session.grabOffsetY;
          session.ghost.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
          setActiveDrag({ kind: session.kind, id: session.id, groupId: session.groupId });
          return;
        }
        updateDrag(session);
      };

      const end = (next: globalThis.PointerEvent) => {
        if (next.pointerId !== session.pointerId) return;
        session.detach();
        if (sessionRef.current !== session) return;
        sessionRef.current = null;
        if (!session.moved) return;

        if (next.type === "pointercancel") suppressedPointerRef.current = null;
        const { kind, groupId, slots, dragIdx, targetIdx } = session;
        const visibleIds = slots.map(slot => slot.id);
        cleanupSession(session, next.type === "pointerup");
        setActiveDrag(null);

        if (next.type === "pointerup" && targetIdx !== dragIdx && targetIdx >= 0 && dragIdx >= 0) {
          if (kind === "item" && groupId) {
            callbacksRef.current.onReorderItem(groupId, visibleIds, dragIdx, targetIdx);
          } else if (kind === "group") {
            callbacksRef.current.onReorderGroup(visibleIds, dragIdx, targetIdx);
          }
        }
      };

      const onBlur = () => cancel(false);
      const onLostCapture = (next: globalThis.PointerEvent) => {
        if (next.pointerId === session.pointerId) cancel(false);
      };
      const onContextMenu = () => cancel();

      const onKeyDown = (next: globalThis.KeyboardEvent) => {
        if (next.key !== "Escape" || !session.moved) return;
        next.preventDefault();
        next.stopPropagation();
        cancel();
      };

      const session: DragSession = {
        ...payload,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        grabOffsetX,
        grabOffsetY,
        sourceTop: startRect.top,
        layoutOffsetY: 0,
        bodyStyle: null,
        moved: false,
        sourceEl,
        ghost: null,
        slots: [],
        dragIdx: -1,
        targetIdx: -1,
        slotShift: 0,
        autoScrollFrame: 0,
        detach: () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          window.removeEventListener("blur", onBlur);
          window.removeEventListener("contextmenu", onContextMenu, true);
          sourceEl.removeEventListener("lostpointercapture", onLostCapture);
          document.removeEventListener("keydown", onKeyDown, true);
        },
      };

      sessionRef.current = session;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      window.addEventListener("blur", onBlur);
      window.addEventListener("contextmenu", onContextMenu, true);
      sourceEl.addEventListener("lostpointercapture", onLostCapture);
      document.addEventListener("keydown", onKeyDown, true);
    },
    [cancel, cleanupSession, disabled, updateDrag]
  );

  return { activeDrag, startDrag };
}
