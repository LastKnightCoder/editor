import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ReactEditor, useSlateSelection, useSlateSelector, useSlateStatic } from "slate-react";
import { Range } from "slate";
import { CursorOverlay, type CursorOverlayData } from "./Cursors";
import type { NodeTreeEditor } from "./withNodeTree";
import type { ContentCollaborationBinding } from "./types";
import { effectiveZoom, isOwnDevice } from "./cursorOverlay";

export function NodeTreeCursors({
  binding,
  containerRef,
}: {
  binding: ContentCollaborationBinding;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const editor = useSlateStatic() as NodeTreeEditor;
  const selection = useSlateSelection();
  const focused = useSlateSelector(editor => ReactEditor.isFocused(editor));
  const owner = useRef(crypto.randomUUID());
  const [overlay, setOverlay] = useState({
    cursors: [] as CursorOverlayData[],
    width: 0,
    height: 0,
    zoom: 1,
  });
  const publishSelection = useCallback(() => {
    const current = binding.awareness.getLocalState()?.nodeTreeSelection;
    if (ReactEditor.isFocused(editor)) {
      binding.awareness.setLocalStateField("nodeTreeSelection", {
        owner: owner.current,
        range: editor.captureNodeTreeSelection(),
      });
    } else if (current?.owner === owner.current)
      binding.awareness.setLocalStateField("nodeTreeSelection", null);
  }, [binding, editor]);
  // Android 输入法可在没有 focusin 事件时恢复焦点，须同时订阅编辑器状态变化。
  useLayoutEffect(publishSelection, [publishSelection, selection, focused]);
  useEffect(() => {
    const document = ReactEditor.getWindow(editor).document;
    const selectionOwner = owner.current;
    document.addEventListener("focusin", publishSelection);
    document.addEventListener("focusout", publishSelection);
    return () => {
      document.removeEventListener("focusin", publishSelection);
      document.removeEventListener("focusout", publishSelection);
      if (binding.awareness.getLocalState()?.nodeTreeSelection?.owner === selectionOwner)
        binding.awareness.setLocalStateField("nodeTreeSelection", null);
    };
  }, [binding, editor, publishSelection]);
  useLayoutEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const container = containerRef.current;
      if (!container) return;
      const local = binding.awareness.getLocalState()?.user?.id;
      const localUserId = typeof local === "string" ? local : undefined;
      const peers: { clientId: number; data: CursorOverlayData["data"]; range: Range }[] = [];
      for (const [clientId, state] of binding.awareness.getStates()) {
        if (clientId === binding.awareness.clientID) continue;
        const userId = typeof state.user?.id === "string" ? state.user.id : undefined;
        if (isOwnDevice(userId, localUserId)) continue;
        const range = editor.resolveNodeTreeSelection(state.nodeTreeSelection?.range);
        if (range)
          peers.push({
            clientId,
            range,
            data: {
              id: userId,
              name: typeof state.user?.name === "string" ? state.user.name.slice(0, 100) : "协作者",
            },
          });
      }
      // 单人阅读不需要光标几何；隐藏正文也不能因光标层渲染而强制布局。
      if (!peers.length) {
        setOverlay(previous => (previous.cursors.length ? { ...previous, cursors: [] } : previous));
        return;
      }
      const origin = container.getBoundingClientRect(),
        next: CursorOverlayData[] = [],
        zoom = effectiveZoom(container);
      const width = container.clientWidth;
      const height = container.clientHeight;
      const scrollTop = container.scrollTop;
      const scrollLeft = container.scrollLeft;
      const box = (rect: DOMRect) => ({
        top: rect.top - origin.top + scrollTop * zoom,
        left: rect.left - origin.left + scrollLeft * zoom,
        width: rect.width,
        height: rect.height,
      });
      for (const { clientId, data, range } of peers) {
        try {
          const selected = ReactEditor.toDOMRange(editor, range);
          const caret = ReactEditor.toDOMRange(editor, {
            anchor: range.focus,
            focus: range.focus,
          }).getBoundingClientRect();
          next.push({
            clientId,
            data,
            caretPosition: box(caret),
            selectionRects: Range.isCollapsed(range)
              ? []
              : Array.from(selected.getClientRects(), box),
          });
        } catch {
          /* 不可见或已删除的节点不绘制旧光标。 */
        }
      }
      setOverlay({ cursors: next, width, height, zoom });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    binding.awareness.on("change", schedule);
    editor.nodeTree.doc.on("afterTransaction", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    if (containerRef.current) observer?.observe(containerRef.current);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      binding.awareness.off("change", schedule);
      editor.nodeTree.doc.off("afterTransaction", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [binding, editor, containerRef]);
  return (
    <CursorOverlay
      cursors={overlay.cursors}
      containerWidth={overlay.width}
      containerHeight={overlay.height}
      zoom={overlay.zoom}
    />
  );
}
