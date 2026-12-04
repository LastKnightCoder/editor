/** React 生命周期接线；标注事务与原生历史协调由 annotationSync 负责。 */

import { useEffect, useMemo, useRef } from "react";
import { useAnnotation, useAnnotationState } from "@embedpdf/react/annotation";
import { useCapability, usePageList } from "@embedpdf/react/runtime";
import { useSelection } from "@embedpdf/react/selection";
import { toast } from "@tau/ui";
import { pdfText } from "../i18n";
import { ANNOTATION_HISTORY } from "./annotationHistory";
import { createAnnotationSync } from "./annotationSync";
import type { ReaderAnnotations } from "./data";

export function useAnnotationSync(store: ReaderAnnotations, sourceFingerprint: string | null) {
  const annotation = useAnnotation();
  const selection = useSelection();
  const history = useCapability(ANNOTATION_HISTORY);
  const pages = usePageList();
  const status = useAnnotationState(state => state.status);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const { getRecords, upsertObject, remove, restore } = store;
  const sync = useMemo(
    () =>
      createAnnotationSync({
        annotation,
        selection,
        history,
        store: { getRecords, upsertObject, remove, restore },
        pages: () => pagesRef.current,
        sourceFingerprint: sourceFingerprint ?? "",
        onError: error => {
          console.error("[pdf-reader] 标注保存或历史操作失败", error);
          toast.error(pdfText("feedback.markupFailed"));
        },
      }),
    [annotation, selection, history, getRecords, upsertObject, remove, restore, sourceFingerprint]
  );

  useEffect(() => {
    if (sourceFingerprint && status === "ready" && store.records && pages.length)
      void sync.restore();
  }, [status, store.records, pages.length, sync, sourceFingerprint]);
  return sync;
}
