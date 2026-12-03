import { useEffect, useState } from "react";
import { callBackground } from "./extension-page";

import { pdfHandoffKey, type PdfHandoffState } from "./pdf-handoff-state";

const readPdfState = (url: string) =>
  callBackground<PdfHandoffState | null>("pdf.importState", { url });

export function usePdfHandoff(url: string, readState = readPdfState) {
  const [state, setState] = useState<PdfHandoffState | null>(null);
  useEffect(() => {
    if (!url) {
      setState(null);
      return;
    }
    let disposed = false;
    let revision = 0;
    setState(null);
    const key = pdfHandoffKey(url);
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !changes[key]) return;
      revision++;
      setState((changes[key].newValue as PdfHandoffState | undefined) ?? null);
    };
    chrome.storage.onChanged.addListener(changed);
    void readState(url)
      .then(next => {
        if (!disposed && !revision) setState(next);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [url, readState]);
  return state;
}
