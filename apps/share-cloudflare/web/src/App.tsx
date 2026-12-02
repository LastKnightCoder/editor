import { useEffect, useState } from "react";
import { loadShare, shareIdFromPath, type ShareLoad } from "./api";
import { t } from "./i18n";
import { ReaderPage, shareTitle } from "./ReaderPage";
import { StatusPage } from "./StatusPage";

export function App() {
  const [shareId] = useState(() => shareIdFromPath(location.pathname));
  const [load, setLoad] = useState<ShareLoad | undefined>(
    shareId ? undefined : { status: "not_found" }
  );
  useEffect(() => {
    if (!shareId) return;
    const controller = new AbortController();
    loadShare(shareId, controller.signal).then(
      next => !controller.signal.aborted && setLoad(next),
      () => undefined
    );
    return () => controller.abort();
  }, [shareId]);
  useEffect(() => {
    // 无法查看的分享不把原标题留在标签页或历史记录里
    const title = load?.status === "ok" ? shareTitle(load.result) : "";
    document.title = title ? `${title} · ${t("app.name")}` : t("app.name");
  }, [load]);

  if (!load)
    return (
      <main className="share-status" aria-busy="true">
        <p className="share-status-loading">{t("status.loading")}</p>
      </main>
    );
  if (load.status !== "ok" || !shareId)
    return <StatusPage status={load.status === "ok" ? "not_found" : load.status} />;
  return <ReaderPage shareId={shareId} result={load.result} />;
}
