import type { ReactNode } from "react";
import { RefreshCw, type LucideIcon } from "lucide-react";
import { Button, Loading, Panel } from "@tau/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { errorMessage } from "../api";

/** 整块空态 / 失败态：图标 + 标题 + 说明 + 动作 */
export function StateBlock({
  icon: Icon,
  title,
  children,
  actions,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Panel className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <span className="bg-accent-soft text-accent-text grid size-11 place-items-center rounded-full">
        <Icon size={20} strokeWidth={1.75} />
      </span>
      <h2 className="text-tau-title text-ink-1 font-semibold">{title}</h2>
      {children && (
        <div className="text-tau-sm text-ink-2 max-w-[440px] leading-[1.7]">{children}</div>
      )}
      {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
    </Panel>
  );
}

export function ErrorState({
  icon,
  title,
  error,
  onRetry,
}: {
  icon: LucideIcon;
  title: string;
  error: unknown;
  onRetry?: () => void;
}) {
  return (
    <StateBlock
      icon={icon}
      title={title}
      actions={
        onRetry && (
          <Button icon={RefreshCw} onClick={onRetry}>
            重试
          </Button>
        )
      }
    >
      {errorMessage(error)}
    </StateBlock>
  );
}

/** 查询的读取中 / 失败态；失败不显示为空或零。 */
export function QueryState({
  query,
  children,
}: {
  query: UseQueryResult<unknown>;
  children: ReactNode;
}) {
  if (query.isPending) return <Loading minHeight={120} />;
  if (query.isError)
    return (
      <div role="alert" className="text-tau-sm text-danger flex items-center gap-3 py-4">
        <span>{errorMessage(query.error)}</span>
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          重试
        </Button>
      </div>
    );
  return <>{children}</>;
}

export function PageHeader({
  title,
  meta,
  actions,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-tau-hero text-ink-1 min-w-0 font-semibold tracking-[-0.01em]">
          {title}
        </h1>
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>
      {meta && <p className="text-tau-sm text-ink-3">{meta}</p>}
    </header>
  );
}

/** 面板内的分组标题 */
export function SectionTitle({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <h3 className="text-tau-sm text-ink-3 flex items-center gap-1.5 font-medium">
      {children}
      {extra && <span className="ml-auto">{extra}</span>}
    </h3>
  );
}

export function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-tau-sm text-danger">
      {errorMessage(error)}
    </p>
  );
}
