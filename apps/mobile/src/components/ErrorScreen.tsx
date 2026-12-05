import { AlertTriangle, RotateCw } from "lucide-react";
import { Button } from "@tau/ui";
import { PageHeader } from "./PageHeader";

export interface ErrorScreenProps {
  title: string;
  description: string;
  /** 可选诊断原文；与 description 相同时不重复展示 */
  detail?: string;
  /** 开发态堆栈 */
  stack?: string;
  retryLabel: string;
  onRetry: () => void;
  /** 传入时在顶部渲染带返回的 PageHeader（页面级失败）；不传则全屏安全区居中 */
  onBack?: () => void;
}

export function ErrorScreen({
  title,
  description,
  detail,
  stack,
  retryLabel,
  onRetry,
  onBack,
}: ErrorScreenProps) {
  const body = (
    <div role="alert" className="flex w-full max-w-sm flex-col items-center text-center">
      <span
        aria-hidden="true"
        className="bg-danger-soft text-danger grid size-14 shrink-0 place-items-center rounded-full"
      >
        <AlertTriangle size={26} strokeWidth={1.75} />
      </span>
      <h1 className="text-ink-1 text-tau-title mt-5 font-semibold">{title}</h1>
      <p className="text-ink-2 text-tau-meta mt-2 leading-relaxed">{description}</p>
      {detail && detail !== description && (
        <p className="text-ink-3 text-tau-micro mt-2 leading-relaxed break-words">{detail}</p>
      )}
      <Button
        variant="primary"
        icon={RotateCw}
        className="mt-6 min-h-11 min-w-36 rounded-full px-6"
        onClick={onRetry}
      >
        {retryLabel}
      </Button>
      {stack ? (
        <pre className="bg-surface border-line-1 text-ink-2 font-tau-mono mt-6 max-h-56 w-full overflow-auto rounded-2xl border p-3.5 text-left text-xs leading-relaxed break-words whitespace-pre-wrap">
          {stack}
        </pre>
      ) : null}
    </div>
  );

  if (onBack) {
    return (
      <div className="mobile-kb-screen bg-page flex flex-col">
        <PageHeader onBack={onBack} />
        <div className="flex flex-1 flex-col items-center justify-center px-6 pb-[calc(24px+var(--mobile-screen-safe-bottom))]">
          {body}
        </div>
      </div>
    );
  }

  return (
    <main className="bg-page flex min-h-dvh w-full flex-col items-center justify-center px-6 pt-[calc(24px+var(--mobile-safe-top))] pb-[calc(24px+var(--mobile-safe-bottom))]">
      {body}
    </main>
  );
}
