/**
 * 白板阅读纸里的 PDF：独立阅读器（同项目里的 PDF 条目，没有对话），从「上次读到的页」打开，
 * 翻页节流写回 pdfs.last_page，白板上同一份 PDF 的卡面跟着换页。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { recordPdfPage } from "@/commands";
import { Loading } from "@tau/ui";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { isMaterialActionActive } from "@/services/material-action-scope";
import type { Pdf, PdfAnnotation } from "@/types";
import { syncLastPage, usePdfLastPage } from "../lastPage";
import { useDatabaseReady } from "../queries";
import { PdfReader } from "./PdfReader";
import {
  initialReadingPosition,
  useReadingPositions,
  type ReadingPosition,
} from "./readingPosition";

const PAGE_SAVE_DELAY = 300;
const READER_COMMANDS = { recordPdfPage };

interface WhiteboardPdfReaderProps {
  pdf: Pdf;
  /** 打开后定位到某条标注（摘录回到原文） */
  annotationId?: number | null;
  prepareSendToBoard?: () => ((record: PdfAnnotation) => void) | null;
  onDragToBoard?: (record: PdfAnnotation, event: React.DragEvent) => void;
}

export function WhiteboardPdfReader(props: WhiteboardPdfReaderProps) {
  const { page, ready, database, connectionId } = usePdfLastPage(props.pdf);
  if (!ready) return <Loading minHeight={0} className="min-w-0 flex-1" />;
  return (
    <WhiteboardPdfSession
      key={`${database}:${connectionId}:${props.pdf.id}`}
      {...props}
      initialPage={page}
    />
  );
}

function WhiteboardPdfSession({
  pdf,
  annotationId,
  prepareSendToBoard,
  onDragToBoard,
  initialPage,
}: WhiteboardPdfReaderProps & { initialPage: number }) {
  const client = useQueryClient();
  const { database } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(READER_COMMANDS, database);
  const isCurrentConnection = useCallback(
    () => isMaterialActionActive({ databaseName: database, connectionId }),
    [database, connectionId]
  );
  const [initialPosition] = useState(() =>
    annotationId ? null : initialReadingPosition(pdf.id, initialPage)
  );
  const pending = useRef<ReadingPosition | null>(null);
  const saved = useRef<number | null>(initialPage);
  const timer = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const position = pending.current;
    if (!position || !isCurrentConnection()) return;
    pending.current = null;
    useReadingPositions.getState().save(pdf.id, position);
    if (position.page === saved.current) return;
    saved.current = position.page;
    void commands
      .recordPdfPage(pdf.id, position.page)
      .then(status => {
        if (status && isCurrentConnection() && saved.current === position.page)
          syncLastPage(client, database, pdf.id, position.page, connectionId);
      })
      .catch(error => {
        if (isCurrentConnection() && saved.current === position.page) saved.current = null;
        console.warn("[pdfs] 记录白板阅读位置失败", error);
      });
  }, [client, database, pdf.id, connectionId, commands, isCurrentConnection]);
  useEffect(() => flush, [flush]);

  const onPositionChange = useCallback(
    (position: ReadingPosition) => {
      if (!isCurrentConnection()) return;
      pending.current = position;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, PAGE_SAVE_DELAY);
    },
    [flush, isCurrentConnection]
  );

  return (
    <PdfReader
      pdf={pdf}
      initialPosition={initialPosition}
      jumpAnnotationId={annotationId ?? null}
      onPositionChange={onPositionChange}
      prepareSendToBoard={prepareSendToBoard}
      onDragToBoard={onDragToBoard}
    />
  );
}
