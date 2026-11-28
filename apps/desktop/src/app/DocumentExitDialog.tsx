import { useEffect, useState } from "react";
import { ChevronRight, RotateCw, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button, Dialog, DialogBody, toast } from "@tau/ui";
import { invoke, isElectron, off, on } from "@/electron";
import type { DocumentExitDecision, DocumentExitRequest } from "@/shared/document-exit";
import { useAppI18n } from "./i18n/react";

export function DocumentExitDialog() {
  const { t } = useAppI18n();
  const [request, setRequest] = useState<DocumentExitRequest | null>(null);
  // 主进程无法中途取消重试中的保存：对话框保持并锁住，成功则窗口随关闭销毁，失败会推来新请求。
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!isElectron) return;
    const receive = (_event: unknown, value: DocumentExitRequest) => {
      setRequest(value);
      setRetrying(false);
    };
    on("documents:exit-blocked", receive);
    return () => off("documents:exit-blocked", receive);
  }, []);
  const decide = async (decision: DocumentExitDecision) => {
    if (!request || retrying) return;
    if (decision === "retry") setRetrying(true);
    try {
      await invoke("documents:exit-decision", request.requestId, decision);
      if (decision !== "retry")
        setRequest(current => (current?.requestId === request.requestId ? null : current));
    } catch (error) {
      setRetrying(false);
      toast.error(error instanceof Error ? error.message : t("exit.failed"));
    }
  };
  return (
    <Dialog
      open={Boolean(request)}
      onOpenChange={open => {
        if (!open) void decide("cancel");
      }}
      title={request?.reason === "quit" ? t("exit.title.quit") : t("exit.title.window")}
      locked={retrying}
      footer={
        <>
          <Button
            variant="ghost"
            disabled={retrying}
            className="text-danger hover:bg-danger-soft hover:text-danger -ml-[10px] px-[10px]"
            onClick={() => void decide("force")}
          >
            {t("exit.force")}
          </Button>
          <span className="flex-1" />
          <Button data-autofocus disabled={retrying} onClick={() => void decide("cancel")}>
            {t("exit.cancel")}
          </Button>
          <Button
            variant="primary"
            icon={RotateCw}
            loading={retrying}
            loadingText={t("exit.retrying")}
            onClick={() => void decide("retry")}
          >
            {t("exit.retry")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <p>{t("exit.description")}</p>
        <ul className="border-line-2 bg-hover text-tau-meta mt-[14px] rounded-[12px] border py-1">
          <li className="flex gap-[10px] px-[14px] py-[7px]">
            <ShieldCheck className="text-ok mt-[2px] size-[15px] shrink-0" strokeWidth={1.75} />
            <span>{t("exit.safe")}</span>
          </li>
          <li className="text-ink-1 flex gap-[10px] px-[14px] py-[7px]">
            <TriangleAlert className="text-warn mt-[2px] size-[15px] shrink-0" strokeWidth={1.75} />
            <span>{t("exit.risk")}</span>
          </li>
        </ul>
        {request?.error && (
          <details className="group text-ink-3 text-tau-meta mt-3">
            <summary className="hover:text-ink-2 inline-flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-[13px] transition-transform group-open:rotate-90" />
              {t("exit.cause")}
            </summary>
            <code className="border-line-2 bg-hover text-ink-2 font-tau-mono mt-1.5 block rounded-[10px] border px-2.5 py-2 text-[11.5px] leading-[1.6] break-all">
              {request.error}
            </code>
          </details>
        )}
      </DialogBody>
    </Dialog>
  );
}
