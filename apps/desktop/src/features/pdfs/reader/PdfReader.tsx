/**
 * PDF 阅读器入口（EmbedPDF v3）：
 * - PdfReaderView：宿主已持有文件与索引状态（阅读页要和对话栏共用它们）；
 * - PdfReader：独立使用（项目里的 PDF 条目），自己读文件、准备索引，没有对话。
 * 以资料库连接 + id + updateTime 作重载键：阅读状态经 pdf:record-* 写入，不改 updateTime，翻页不会重挂载。
 */

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMemoizedFn } from "ahooks";
import { annotationPlugin } from "@embedpdf/react/annotation";
import { interactionPlugin } from "@embedpdf/react/interaction";
import { linkPlugin } from "@embedpdf/react/link";
import { outlinePlugin } from "@embedpdf/react/outline";
import { renderPlugin } from "@embedpdf/react/render";
import { DocumentGate, Viewer, type AnyPlugin, type Kernel } from "@embedpdf/react/runtime";
import { searchPlugin } from "@embedpdf/react/search";
import { selectionPlugin } from "@embedpdf/react/selection";
import { stagePlugin } from "@embedpdf/react/stage";
import { Loading } from "@tau/ui";
import { ErrorState } from "@/components/ErrorState";
import { getDatabaseConnection, subscribeDatabaseConnections } from "@/services/command-context";
import type { Pdf } from "@/types";
import { pdfText, usePdfI18n } from "../i18n";
import { useDatabaseReady } from "../queries";
import { usePdfIndex } from "./data";
import { getPdfEngine } from "./engine";
import { annotationHistoryPlugin } from "./annotationHistory";
import { PdfPasswordPrompt } from "./components/PdfPasswordPrompt";
import { SPLIT_STAGE_TOKEN, THUMBS_STAGE_TOKEN } from "./readerContext";
import { ReaderLayout, type ReaderLayoutProps } from "./ReaderLayout";
import { nativeAnnotationTextPlugin } from "./nativeAnnotationText";
import { usePdfFile, type PdfFileSource } from "./usePdfFile";

type LayoutPassThrough = Pick<
  ReaderLayoutProps,
  | "jumpTarget"
  | "jumpTextFallback"
  | "jumpAnnotationId"
  | "initialPosition"
  | "onPositionChange"
  | "onPageCountChange"
  | "onAskAI"
  | "leftToggleInHud"
  | "leftOpenControlled"
  | "onLeftOpenChange"
  | "leftTabRequest"
  | "embedded"
  | "excerptActionLabel"
  | "onExcerpt"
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
    stagePlugin({
      id: "stage-split",
      token: SPLIT_STAGE_TOKEN,
      zoom: { mode: "fit-width" },
      padding: { top: 18, right: 20, bottom: 24, left: 20 },
      gap: 16,
      zoomGestures: true,
      panFallback: true,
      interaction: false,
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
    nativeAnnotationTextPlugin(),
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

export function PdfReaderView(props: PdfReaderViewProps) {
  const { database } = useDatabaseReady();
  const connectionId = useSyncExternalStore(
    subscribeDatabaseConnections,
    () => getDatabaseConnection(database)?.connectionId
  );
  return (
    <PdfReaderSession
      key={`${database}:${connectionId}:${props.pdf.id}-${props.pdf.updateTime}`}
      {...props}
    />
  );
}

function PdfReaderSession({ pdf, file, index, ...layout }: PdfReaderViewProps) {
  usePdfI18n();

  const { database } = useDatabaseReady();
  const plugins = useMemo(buildPlugins, []);
  const [passwordDraft, setPasswordDraft] = useState("");
  const session = useRef({
    position: layout.initialPosition ?? null,
    password: undefined as string | undefined,
  });
  const getPassword = useMemoizedFn(() => session.current.password);
  const onUnlocked = (password: string) => {
    session.current.password = password;
    setPasswordDraft("");
    void index.ensure(password).catch(() => undefined);
  };
  const getInitialPosition = useMemoizedFn(() => session.current.position);
  const onPositionChange = useMemoizedFn(
    (position: NonNullable<typeof session.current.position>) => {
      session.current.position = position;
      layout.onPositionChange?.(position);
    }
  );
  const openDocument = (kernel: Kernel) => {
    if (!file.bytes) return;
    // Viewer 在保活恢复时重建内核，必须在每次启动时读取最新会话密码。
    void kernel.documents
      .open(
        { kind: "bytes", bytes: file.bytes.slice() },
        { name: pdf.fileName, password: session.current.password }
      )
      .catch(() => undefined);
  };

  // 宿主是左右排列（阅读器｜对话栏），加载 / 出错时也要撑满阅读器那一格
  if (file.error) {
    return <ReaderOpenError pdf={pdf} error={file.error} />;
  }
  if (!file.bytes) {
    return <Loading minHeight={0} className="min-w-0 flex-1" />;
  }

  return (
    <Viewer
      engine={getPdfEngine()}
      plugins={plugins}
      onReady={openDocument}
      identity={READER_IDENTITY}
      fallback={<Loading minHeight={0} className="min-w-0 flex-1" />}
      renderError={err => <ReaderOpenError pdf={pdf} error={err} />}
    >
      <DocumentGate
        fallback={<Loading minHeight={0} className="min-w-0 flex-1" />}
        locked={doc => (
          <PdfPasswordPrompt
            docId={doc.id}
            fileName={pdf.fileName}
            initialError={doc.passwordProvided}
            password={passwordDraft}
            onPasswordChange={setPasswordDraft}
            onUnlocked={onUnlocked}
          />
        )}
        error={doc => <ReaderOpenError pdf={pdf} error={doc.error} />}
      >
        <ReaderLayout
          pdf={pdf}
          resolvedPath={file.resolvedPath}
          fileBytes={file.bytes}
          mainDbName={database}
          index={index}
          getPassword={getPassword}
          {...layout}
          getInitialPosition={getInitialPosition}
          onPositionChange={onPositionChange}
        />
      </DocumentGate>
    </Viewer>
  );
}

/** 独立阅读器（无对话）：左面板开关放进 HUD */
export function PdfReader({
  pdf,
  fallbackPath,
  ...layout
}: { pdf: Pdf; fallbackPath?: string } & LayoutPassThrough) {
  usePdfI18n();

  const file = usePdfFile(pdf, fallbackPath);
  const index = usePdfIndex(pdf, file.resolvedPath);
  return <PdfReaderView pdf={pdf} file={file} index={index} leftToggleInHud {...layout} />;
}
