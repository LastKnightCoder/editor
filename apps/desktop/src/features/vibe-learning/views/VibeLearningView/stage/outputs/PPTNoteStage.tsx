import { useMemo } from "react";
import type { Descendant } from "slate";
import { isElectron } from "@/electron";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { useHtmlPreviewUrl } from "@/utils/html-preview";
import { compileNotePpt } from "./noteExport";

const t = notebookTranslator.t;

interface PPTNoteStageProps {
  content: Descendant[];
}

export function PPTNoteStage({ content }: PPTNoteStageProps) {
  useNotebookI18n();
  const ppt = useMemo(() => compileNotePpt(content), [content]);
  const previewUrl = useHtmlPreviewUrl(ppt.html);

  if (ppt.error) {
    return <p role="alert">{ppt.error}</p>;
  }

  return (
    <div className="h-full bg-black">
      {isElectron ? (
        <webview
          src={previewUrl}
          partition="persist:ppt-preview"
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
          src={previewUrl}
          className="h-full w-full border-0"
          sandbox="allow-scripts allow-same-origin"
          title={t("note.pptPreview")}
        />
      )}
    </div>
  );
}
