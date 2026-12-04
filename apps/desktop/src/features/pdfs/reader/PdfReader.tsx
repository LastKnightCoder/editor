/**
 * PDF 阅读器入口（EmbedPDF v3）：
 * - PdfReaderView：宿主已持有文件与索引状态（阅读页要和对话栏共用它们）；
 * - PdfReader：独立使用（项目里的 PDF 条目），自己读文件、准备索引，没有对话。
 * 以 id + updateTime 作重载键：阅读状态经 pdf:record-* 写入，不改 updateTime，翻页不会重挂载。
 */

import { useMemo, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { annotationPlugin } from "@embedpdf/react/annotation";
import { interactionPlugin } from "@embedpdf/react/interaction";
import { linkPlugin } from "@embedpdf/react/link";
import { outlinePlugin } from "@embedpdf/react/outline";
import { renderPlugin } from "@embedpdf/react/render";
import {
  DocumentGate,
  Viewer,
  type AnyPlugin,
  type InitialDocument,
} from "@embedpdf/react/runtime";
import { searchPlugin } from "@embedpdf/react/search";
import { selectionPlugin } from "@embedpdf/react/selection";
import { stagePlugin } from "@embedpdf/react/stage";
import { Loading } from "@tau/ui";
import { ErrorState } from "@/components/ErrorState";
import type { Pdf } from "@/types";
import { pdfText, usePdfI18n } from "../i18n";
import { useDatabaseReady } from "../queries";
import { usePdfIndex } from "./data";
import { getPdfEngine } from "./engine";
import { annotationHistoryPlugin } from "./annotationHistory";
import { THUMBS_STAGE_TOKEN } from "./readerContext";
import { ReaderLayout, type ReaderLayoutProps } from "./ReaderLayout";
import { usePdfFile, type PdfFileSource } from "./usePdfFile";

type LayoutPassThrough = Pick<
  ReaderLayoutProps,
  | "jumpTarget"
  | "jumpAnnotationId"
  | "initialPosition"
  | "onPositionChange"
  | "onAskAI"
  | "leftToggleInHud"
  | "onOpenChat"
  | "prepareSendToBoard"
  | "onDragToBoard"
>;

function buildPlugins(): AnyPlugin[] {
  return [
    stagePlugin({
      zoom: { mode: "fit-width" },
      // 末页下方多留出悬浮 HUD 的高度，滚到底时最后几行不被挡住
      padding: { top: 24, right: 24, bottom: 88, left: 24 },
      gap: 18,
      zoomGestures: true,
      panFallback: true,
      responsive: [],
    }),
    stagePlugin({
      id: "stage-thumbs",
      token: THUMBS_STAGE_TOKEN,
      layout: "grid",
      columns: 1,
      zoom: { mode: "fit-width" },
      padding: { top: 10, right: 10, bottom: 10, left: 10 },
      gap: { px: 14 },
      pageFrame: { top: 0, right: 0, bottom: 24, left: 0 },
      interaction: false,
      zoomGestures: false,
      responsive: [],
    }),
    renderPlugin({
      snapshot: { scale: 2 },
    }),
    interactionPlugin(),
    selectionPlugin(),
    annotationPlugin({
      editable: false,
      afterCreate: { select: false, tool: "default", editText: false },
    }),
    linkPlugin(),
    searchPlugin(),
    outlinePlugin(),
    annotationHistoryPlugin(),
  ];
}

const READER_IDENTITY = { displayName: "Tau User" } as const;

interface PdfReaderViewProps extends LayoutPassThrough {
  pdf: Pdf;
  file: PdfFileSource;
  index: ReturnType<typeof usePdfIndex>;
}

function ReaderOpenError({ pdf, error }: { pdf: Pdf; error: unknown }) {
  usePdfI18n();
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <ErrorState
        size="page"
        error={error}
        title={pdfText("reader.openFailed")}
        description={
          pdf.isLocal ? pdfText("reader.localFailedHint") : pdfText("reader.remoteFailedHint")
        }
        className="flex-1"
      />
    </div>
  );
}

export function PdfReaderView({ pdf, file, index, ...layout }: PdfReaderViewProps) {
  usePdfI18n();

  const { database } = useDatabaseReady();
  const plugins = useMemo(buildPlugins, []);
  const identity = `${pdf.id}-${pdf.updateTime}`;
  const session = useRef({ identity, position: layout.initialPosition ?? null });
  if (session.current.identity !== identity) {
    session.current = { identity, position: layout.initialPosition ?? null };
  }
  const getInitialPosition = useMemoizedFn(() => session.current.position);
  const onPositionChange = useMemoizedFn(
    (position: NonNullable<typeof session.current.position>) => {
      session.current.position = position;
      layout.onPositionChange?.(position);
    }
  );
  const initialDocuments = useMemo<InitialDocument[]>(
    () =>
      file.bytes
        ? [{ source: { kind: "bytes", bytes: file.bytes.slice() }, name: pdf.fileName }]
        : [],
    [file.bytes, pdf.fileName]
  );

  // 宿主是左右排列（阅读器｜对话栏），加载 / 出错时也要撑满阅读器那一格
  if (file.error) {
    return <ReaderOpenError pdf={pdf} error={file.error} />;
  }
  if (initialDocuments.length === 0) {
    return <Loading minHeight={0} className="min-w-0 flex-1" />;
  }

  return (
    <Viewer
      key={`embed-pdf-${identity}`}
      engine={getPdfEngine()}
      plugins={plugins}
      initialDocuments={initialDocuments}
      identity={READER_IDENTITY}
      fallback={<Loading minHeight={0} className="min-w-0 flex-1" />}
      renderError={err => <ReaderOpenError pdf={pdf} error={err} />}
    >
      <DocumentGate
        fallback={<Loading minHeight={0} className="min-w-0 flex-1" />}
        locked={doc => (
          <ReaderOpenError pdf={pdf} error={new Error(`PDF 需要密码解锁：${doc.name}`)} />
        )}
        error={doc => <ReaderOpenError pdf={pdf} error={doc.error} />}
      >
        <ReaderLayout
          pdf={pdf}
          resolvedPath={file.resolvedPath}
          fileBytes={file.bytes}
          mainDbName={database}
          index={index}
          {...layout}
          getInitialPosition={getInitialPosition}
          onPositionChange={onPositionChange}
        />
      </DocumentGate>
    </Viewer>
  );
}

/** 独立阅读器（无对话）：左面板开关放进 HUD */
export function PdfReader({ pdf, ...layout }: { pdf: Pdf } & LayoutPassThrough) {
  usePdfI18n();

  const file = usePdfFile(pdf);
  const index = usePdfIndex(pdf, file.resolvedPath);
  return <PdfReaderView pdf={pdf} file={file} index={index} leftToggleInHud {...layout} />;
}
