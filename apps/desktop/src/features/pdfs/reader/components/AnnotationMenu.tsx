/**
 * 点中已有文本标注时的浮动工具条：挂在 v3 `<AnnotationMenu>` 上，由引擎按视口自动定位。
 * 仅对受 Tau 管理的数据库标注显示工具条（外部 PDF 原生嵌入标注不接入 Tau 编辑流）。
 * Esc 经页面浮层仲裁取消选中。
 */

import type { Annotation } from "@embedpdf/engine";
import {
  AnnotationMenu as EngineAnnotationMenu,
  useAnnotation,
  useAnnotationState,
} from "@embedpdf/react/annotation";
import { useOverlayDismiss } from "@/page/PageProvider";
import type { PdfAnnotation } from "@/types";
import { annotationColor, hasNote, markupStyleOf } from "../annotationModel";
import { overlayProps, useReader } from "../readerContext";
import { FloatToolbar } from "./FloatToolbar";
import { ToolbarPluginActions } from "./PluginAnnotationActions";

interface AnnotationMenuProps {
  recordForAnnotation: (ann: Annotation) => PdfAnnotation | null;
}

export function AnnotationMenu({ recordForAnnotation }: AnnotationMenuProps) {
  const reader = useReader();
  const annotation = useAnnotation();
  const selected = useAnnotationState(state => state.selected);

  const selectedAnn = selected.length === 1 ? selected[0] : null;
  const record = selectedAnn ? recordForAnnotation(selectedAnn) : null;
  const style = record ? markupStyleOf(record.annotation) : null;
  const active = Boolean(record && style);

  useOverlayDismiss(() => annotation.selection.clear(), active);

  if (!record || !style) return null;

  return (
    <EngineAnnotationMenu gap={10} placement="top">
      <div
        {...overlayProps}
        className="pointer-events-auto"
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
      >
        <FloatToolbar
          mode="annotation"
          color={annotationColor(record)}
          markupStyle={style}
          hasNote={hasNote(record)}
          canAsk={reader.canAsk}
          onColor={color => reader.recolor(record, color)}
          onSelectStyle={style => reader.setStyle(record, style)}
          onNote={() => reader.openNote(record)}
          onToCard={() => reader.toCard(record)}
          onToFlashcard={() => reader.toFlashcard(record)}
          insertToDocLabel={reader.insertToDocLabel}
          onInsertToDoc={
            reader.insertRecordToDoc ? () => reader.insertRecordToDoc?.(record) : undefined
          }
          onAsk={() => reader.ask(record)}
          onQuickAsk={action => reader.quickAskRecord(record, action)}
          onSendToBoard={reader.canSendToBoard ? () => reader.sendToBoard(record) : undefined}
          sendToBoardLabel={reader.sendToBoardLabel}
          sendToBoardAccent={reader.sendToBoardAccent}
          onSendDragStart={
            reader.dragToBoard ? event => reader.dragToBoard?.(record, event) : undefined
          }
          onCopy={() => reader.copy(record)}
          onDelete={() => reader.remove(record)}
          extra={<ToolbarPluginActions recordId={record.id} />}
        />
      </div>
    </EngineAnnotationMenu>
  );
}
