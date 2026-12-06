import { useEffect, useMemo, useRef } from "react";
import type { Descendant } from "slate";
import { useThemeStore } from "@tau/themes/react";
import { isElectron } from "@/electron";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import type { VLResource } from "@/types/vibe-learning";
import { useHtmlPreviewUrl } from "@/utils/html-preview";
import {
  enhanceReportHtmlWithCitations,
  parseReportCitationBridgePayload,
} from "@/utils/reportCitations";
import type { VLCitationTarget } from "@/utils/vlCitation";
import { extractNoteReportHtml } from "./noteExport";

const t = notebookTranslator.t;

interface ReportNoteStageProps {
  content: Descendant[];
  projectId: number;
  mainDbName: string;
  resources?: VLResource[];
  onCitationClick?: (target: VLCitationTarget) => void;
}

export function ReportNoteStage({
  content,
  projectId,
  mainDbName,
  resources,
  onCitationClick,
}: ReportNoteStageProps) {
  useNotebookI18n();
  const themeKey = useThemeStore(state => state.theme);
  const themeMode = useThemeStore(state => state.mode);

  const reportHtmlContent = useMemo(() => extractNoteReportHtml(content), [content]);
  const resourceNameMap = useMemo(
    () => new Map((resources ?? []).map(item => [item.id, item.name])),
    [resources]
  );

  const reportJumpHint = t("citation.jump");
  const reportMissingLabel = t("citation.missing");
  const previewHtml = useMemo(() => {
    if (!reportHtmlContent) return "";
    return enhanceReportHtmlWithCitations(reportHtmlContent, {
      databaseName: mainDbName,
      projectId,
      resourceNames: resourceNameMap,
      jumpHint: reportJumpHint,
      missingLabel: reportMissingLabel,
      theme: { key: themeKey, mode: themeMode },
    });
  }, [
    reportHtmlContent,
    mainDbName,
    projectId,
    resourceNameMap,
    themeKey,
    themeMode,
    reportJumpHint,
    reportMissingLabel,
  ]);

  const previewUrl = useHtmlPreviewUrl(previewHtml);
  const webviewRef = useRef<HTMLElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onCitationClickRef = useRef(onCitationClick);
  onCitationClickRef.current = onCitationClick;

  // 监听报告预览内的 :vlref 角标点击桥接事件（Electron webview 经 console-message，Web 经 postMessage）
  useEffect(() => {
    if (!previewUrl) return;
    if (isElectron) {
      const webview = webviewRef.current;
      if (!webview) return;
      const onConsoleMessage = (event: Event) => {
        const message = (event as Event & { message?: unknown }).message;
        const target = parseReportCitationBridgePayload(message, {
          databaseName: mainDbName,
          projectId,
        });
        if (target) onCitationClickRef.current?.(target);
      };
      webview.addEventListener("console-message", onConsoleMessage);
      return () => webview.removeEventListener("console-message", onConsoleMessage);
    }

    const onWindowMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const target = parseReportCitationBridgePayload(event.data, {
        databaseName: mainDbName,
        projectId,
      });
      if (target) onCitationClickRef.current?.(target);
    };
    window.addEventListener("message", onWindowMessage);
    return () => window.removeEventListener("message", onWindowMessage);
  }, [previewUrl, mainDbName, projectId]);

  return (
    <div className="bg-surface h-full">
      {isElectron ? (
        <webview
          ref={el => {
            webviewRef.current = el as HTMLElement | null;
          }}
          src={previewUrl}
          partition="persist:report-preview"
          webpreferences="sandbox=true,contextIsolation=true,nodeIntegration=false"
          allowpopups={false}
          style={{
            width: "100%",
            height: "100%",
            border: "none",
          }}
        />
      ) : (
        <iframe
          ref={iframeRef}
          src={previewUrl}
          className="h-full w-full border-0"
          sandbox="allow-scripts allow-same-origin"
          title={t("note.reportPreview")}
        />
      )}
    </div>
  );
}
