/**
 * 批量操作通用 UI 原语（卡片 / 文章 / 项目文档 / PDF / 音视频共用）：
 * - SelectionCheckbox：未选中透明底细描边（无突兀白底方块），选中陶土实底；支持半选、封面高对比与项目树连带继承态。
 * - BatchDeleteBar：纸顶工具栏下方原位展开条（推开内容不遮挡），可选插入领域批量整理动作槽位。
 * - BatchDeleteDialog：基于 @tau/ui Dialog 的批量删除确认弹窗，承载异步影响检查、双桶后果、执行进度与部分失败重试。
 */

import { useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { AlertTriangle, Check, Minus, ShieldCheck, Trash2 } from "lucide-react";
import { Button, Dialog, DialogBody, Spinner, cn } from "@tau/ui";
import { useListI18n } from "./i18n";
import type { BatchDeleteExecutionResult } from "../../../../shared/batch-deletion";
import { usePageOptional } from "@/page/PageProvider";
import { PageViewportContext } from "@/page/viewport";

/* ---------- SelectionCheckbox ---------- */

export interface SelectionCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  /** 项目树连带继承态（不可单独取消，随父目录删除） */
  inherited?: boolean;
  /** 置于彩色封面之上时提高未选中描边对比度 */
  onCover?: boolean;
  label?: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  className?: string;
}

export function SelectionCheckbox({
  checked,
  indeterminate = false,
  inherited = false,
  onCover = false,
  label,
  onClick,
  className,
}: SelectionCheckboxProps) {
  const { t } = useListI18n();
  const active = checked || indeterminate;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked || inherited}
      aria-label={label ?? (inherited ? t("batch.inheritedHint") : t("batch.selectItem"))}
      title={inherited ? t("batch.inheritedHint") : undefined}
      onClick={onClick}
      className={cn(
        "group/sck inline-grid size-6 shrink-0 place-items-center rounded-[6px] outline-none",
        "focus-visible:shadow-[var(--tau-focus-ring)]",
        inherited ? "cursor-default" : "cursor-pointer",
        className
      )}
    >
      <span
        className={cn(
          "ease-tau-out grid size-4 place-items-center rounded-[5px] transition-[background-color,box-shadow] duration-[130ms]",
          inherited
            ? "bg-accent-soft text-accent-text shadow-[inset_0_0_0_1.5px_var(--tau-accent)]"
            : active
              ? "bg-accent text-ink-inverse shadow-none"
              : onCover
                ? "bg-transparent shadow-[inset_0_0_0_1.5px_rgba(67,57,44,0.46)] group-hover/sck:shadow-[inset_0_0_0_1.5px_var(--tau-accent)]"
                : "bg-transparent shadow-[inset_0_0_0_1.5px_var(--tau-ink-3)] group-hover/sck:shadow-[inset_0_0_0_1.5px_var(--tau-accent)]"
        )}
      >
        {inherited ? (
          <Check className="size-[11px]" strokeWidth={2.75} aria-hidden />
        ) : indeterminate ? (
          <Minus className="size-[11px]" strokeWidth={2.75} aria-hidden />
        ) : checked ? (
          <Check className="size-[11px]" strokeWidth={2.75} aria-hidden />
        ) : null}
      </span>
    </button>
  );
}

/* ---------- BatchDeleteBar ---------- */

export interface BatchDeleteBarProps {
  open: boolean;
  count: number;
  /** 选中态文案（如「已选 3 张」） */
  selectedLabel: ReactNode;
  /** 补充元信息（字数、置顶、分页范围等） */
  summary?: ReactNode;
  allSelected: boolean;
  selectAllLabel: string;
  selectAllDisabled?: boolean;
  /** 领域专属批量动作（如 PDF 打标签/设状态/建索引、音视频转写/加入项目） */
  actions?: ReactNode;
  ariaLabel?: string;
  onToggleAll(): void;
  onDelete(): void;
  onExit(): void;
  className?: string;
}

export function BatchDeleteBar({
  open,
  count,
  selectedLabel,
  summary,
  allSelected,
  selectAllLabel,
  selectAllDisabled = false,
  actions,
  ariaLabel,
  onToggleAll,
  onDelete,
  onExit,
  className,
}: BatchDeleteBarProps) {
  const { t } = useListI18n();
  return (
    <div
      className={cn(
        "ease-tau-out grid flex-none transition-[grid-template-rows] duration-200",
        className
      )}
      style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      aria-hidden={!open}
      inert={!open}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          role="toolbar"
          aria-label={ariaLabel ?? t("batch.toggle")}
          className="border-line-1 bg-surface-hover mt-2 mb-1 flex min-h-[42px] flex-wrap items-center gap-1.5 rounded-[11px] border px-3 py-1"
        >
          <span className="text-tau-meta text-ink-1 mr-1 inline-flex items-center gap-1.5 font-semibold tabular-nums">
            <span className="bg-accent size-[7px] shrink-0 rounded-full" />
            {count > 0 ? selectedLabel : t("batch.toggle")}
            <span className="text-ink-3 text-[11.5px] font-normal">
              {count > 0 ? summary : `· ${t("batch.modeHint")}`}
            </span>
          </span>
          <Button variant="ghost" size="sm" disabled={selectAllDisabled} onClick={onToggleAll}>
            {allSelected ? t("batch.deselectAll") : selectAllLabel}
          </Button>
          {actions && (
            <>
              <span className="bg-line-1 mx-0.5 h-4 w-px shrink-0" />
              {actions}
            </>
          )}
          <span className="flex-1" />
          <Button
            variant="danger"
            size="sm"
            icon={Trash2}
            disabled={count === 0}
            onClick={onDelete}
          >
            {count > 0 ? t("batch.deleteCount", { count }) : t("batch.delete")}
          </Button>
          <Button variant="ghost" size="sm" onClick={onExit}>
            {t("batch.done")}
            <kbd className="text-tau-micro text-ink-3 font-sans">Esc</kbd>
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ---------- BatchDeleteDialog ---------- */

export interface BatchDeleteImpactSummary {
  title?: string;
  dangerTitle?: string;
  dangerPoints: string[];
  safeTitle?: string;
  safePoints?: string[];
  /** 纯解绑/移除场景（无永久数据丢失）时主按钮用 primary 语义 */
  isDanger?: boolean;
  confirmLabel?: string;
  blockingReason?: string;
}

export interface BatchDeleteDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  context?: string;
  previewTitles: readonly string[];
  totalCount: number;
  /** 默认确认按钮文案（加载影响前同样生效） */
  confirmLabel?: string;
  /** 影响检查失败时的重试按钮文案 */
  retryLabel?: string;
  /** 弹窗打开时异步查询影响（视频共享笔记、关联引用等） */
  loadImpact: () => Promise<BatchDeleteImpactSummary>;
  /** 执行删除；支持通过 onProgress 汇报进度与返回部分失败明细 */
  onExecute: (
    onProgress: (done: number, total: number) => void,
    retryOnlyIds?: readonly (string | number)[]
  ) => Promise<BatchDeleteExecutionResult>;
  /** 批次结果返回并释放离页锁后触发，包含部分失败的批次。 */
  onExecuted?: (result: BatchDeleteExecutionResult) => void;
  /** 全部成功完成后触发 */
  onCompleted?: (succeededCount: number) => void;
}

type DialogPhase =
  | "checking"
  | "check-failed"
  | "ready"
  | "deleting"
  | "partial-failed"
  | "execute-failed";

/** 每次打开固定一次任务，列表缓存刷新不能替换已确认的目标或执行回调。 */
export function BatchDeleteDialog(props: BatchDeleteDialogProps) {
  const [session, setSession] = useState(() => ({ open: props.open, version: 0, props }));
  if (session.open !== props.open) {
    setSession({
      open: props.open,
      version: session.version + (props.open ? 1 : 0),
      props: props.open ? props : session.props,
    });
  }
  return <BatchDeleteSession key={session.version} {...session.props} open={props.open} />;
}

function BatchDeleteSession({
  open,
  onOpenChange,
  title,
  context,
  previewTitles,
  totalCount,
  confirmLabel: defaultConfirmLabel,
  retryLabel,
  loadImpact,
  onExecute,
  onExecuted,
  onCompleted,
}: BatchDeleteDialogProps) {
  const { t } = useListI18n();
  const viewport = useContext(PageViewportContext);
  const presented = !viewport || (viewport.active && !viewport.restoring);
  const [phase, setPhase] = useState<DialogPhase>("checking");
  const [impact, setImpact] = useState<BatchDeleteImpactSummary | null>(null);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [progress, setProgress] = useState({ done: 0, total: totalCount });
  const [partialResult, setPartialResult] = useState<BatchDeleteExecutionResult | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const running = useRef(false);
  const succeeded = useRef(0);
  const checkedAttempt = useRef(-1);
  const impactRequest = useRef<{
    attempt: number;
    promise: Promise<BatchDeleteImpactSummary>;
  } | null>(null);
  const registerLeaveGuard = usePageOptional()?.registerLeaveGuard;
  useEffect(() => {
    if (!open) return;
    return registerLeaveGuard?.(() => !running.current);
  }, [open, registerLeaveGuard]);

  useEffect(() => {
    if (!open) {
      setImpact(null);
      setPartialResult(null);
      return;
    }
    if (checkedAttempt.current === checkAttempt) return;
    let cancelled = false;
    if (impactRequest.current?.attempt !== checkAttempt) {
      setPhase("checking");
      setImpact(null);
      setPartialResult(null);
      setProgress({ done: 0, total: totalCount });
      impactRequest.current = {
        attempt: checkAttempt,
        promise: Promise.resolve().then(loadImpact),
      };
    }
    void impactRequest.current.promise
      .then(result => {
        if (cancelled) return;
        checkedAttempt.current = checkAttempt;
        setImpact(result);
        setPhase("ready");
      })
      .catch(error => {
        if (cancelled) return;
        checkedAttempt.current = checkAttempt;
        console.error("[batch-delete] 读取删除影响失败", error);
        setPhase("check-failed");
      });
    return () => {
      cancelled = true;
    };
  }, [open, loadImpact, totalCount, checkAttempt]);

  const runDelete = async (retryIds?: readonly (string | number)[]) => {
    if (running.current || impact?.blockingReason) return;
    running.current = true;
    const runTotal = retryIds ? retryIds.length : totalCount;
    setPhase("deleting");
    setProgress({ done: 0, total: runTotal });
    try {
      const result = await onExecute((done, total) => setProgress({ done, total }), retryIds);
      running.current = false;
      succeeded.current += result.succeededCount;
      if (result.failed.length > 0) {
        setPartialResult({ ...result, succeededCount: succeeded.current });
        setPhase("partial-failed");
        onExecuted?.(result);
        return;
      }
      onOpenChange(false);
      onExecuted?.(result);
      onCompleted?.(succeeded.current);
    } catch (error) {
      console.error("[batch-delete] 批量删除执行失败", error);
      setExecutionError(error instanceof Error ? error.message : t("batch.checkFailed"));
      setPhase("execute-failed");
    } finally {
      running.current = false;
    }
  };

  const locked = phase === "deleting";
  const isDanger = impact?.isDanger ?? true;
  const shownTitles = previewTitles.slice(0, 3);
  const hasMoreTitles = totalCount > shownTitles.length;
  const confirmLabel =
    impact?.confirmLabel ??
    defaultConfirmLabel ??
    (isDanger ? t("batch.confirmDelete") : t("batch.confirmRemove"));
  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <Dialog
      open={open && presented}
      onOpenChange={next => {
        if (locked && !next) return;
        onOpenChange(next);
      }}
      title={impact?.title ?? title}
      context={context}
      locked={locked}
      width={468}
      footer={
        phase === "execute-failed" ? (
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            {t("batch.closeKeepFailed")}
          </Button>
        ) : phase === "partial-failed" && partialResult ? (
          <>
            <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              {t("batch.closeKeepFailed")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => void runDelete(partialResult.failed.map(item => item.id))}
            >
              {t("batch.retryFailed", { count: partialResult.failed.length })}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={locked}
              data-autofocus={isDanger || undefined}
              onClick={() => onOpenChange(false)}
            >
              {t("batch.cancel")}
            </Button>
            <Button
              variant={isDanger ? "danger" : "primary"}
              size="sm"
              disabled={phase !== "ready" || Boolean(impact?.blockingReason)}
              loading={locked}
              data-autofocus={!isDanger || undefined}
              onClick={() => void runDelete()}
            >
              {confirmLabel}
            </Button>
          </>
        )
      }
    >
      <DialogBody className="flex flex-col gap-3">
        {(impact?.blockingReason || executionError) && (
          <p role="alert" className="text-danger m-0 text-xs leading-relaxed">
            {impact?.blockingReason || executionError}
          </p>
        )}
        {shownTitles.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {shownTitles.map((itemTitle, index) => (
              <span
                key={index}
                title={itemTitle}
                className="border-line-1 bg-surface-hover text-ink-2 inline-flex h-[23px] max-w-[195px] items-center rounded-[6px] border px-2 text-[11.5px]"
              >
                <span className="truncate">{itemTitle}</span>
              </span>
            ))}
            {hasMoreTitles && (
              <span className="border-line-1 bg-surface-hover text-ink-3 inline-flex h-[23px] items-center rounded-[6px] border px-2 text-[11.5px] tabular-nums">
                {t("batch.moreItems", { count: totalCount })}
              </span>
            )}
          </div>
        )}

        {phase === "checking" && (
          <div className="border-line-1 bg-surface-hover text-ink-2 flex items-center gap-2 rounded-[10px] border px-3 py-3 text-xs">
            <Spinner className="size-3.5" />
            <span>{t("batch.checking")}</span>
          </div>
        )}

        {phase === "check-failed" && (
          <div className="border-danger/30 bg-danger-soft text-danger flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2.5 text-xs">
            <span>{t("batch.checkFailed")}</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCheckAttempt(value => value + 1)}
            >
              {retryLabel ?? t("batch.retry")}
            </Button>
          </div>
        )}

        {phase === "deleting" && (
          <div className="border-line-1 bg-surface-hover flex flex-col gap-2 rounded-[10px] border px-3 py-3 text-xs tabular-nums">
            <div className="text-ink-2 flex items-center justify-between">
              <span className="inline-flex items-center gap-2">
                <Spinner className="text-danger size-3.5" />
                {progress.total > 1
                  ? t("batch.deletingProgress", { done: progress.done, total: progress.total })
                  : t("batch.deleting")}
              </span>
              <span className="text-ink-1 font-semibold">
                {progress.done} / {progress.total}
              </span>
            </div>
            <div className="bg-line-1 h-[5px] overflow-hidden rounded-full">
              <div
                className="bg-danger ease-tau-out h-full rounded-full transition-[width] duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {phase === "partial-failed" && partialResult && (
          <>
            <div className="border-warn/30 bg-warn-soft rounded-[10px] border px-3 py-2.5 text-xs leading-relaxed">
              <div className="text-warn mb-1 flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.75} />
                {t("batch.partialTitle", {
                  succeeded: partialResult.succeededCount,
                  failed: partialResult.failed.length,
                })}
              </div>
              <ul className="text-ink-1 m-0 list-disc space-y-0.5 pl-4">
                {partialResult.failed.slice(0, 5).map((item, idx) => (
                  <li key={`${item.id}-${idx}`}>
                    <span className="font-medium">{item.title}</span>：{item.reason}
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-ink-2 m-0 text-xs leading-relaxed">{t("batch.partialHint")}</p>
          </>
        )}

        {phase === "ready" && impact && (
          <>
            {impact.dangerPoints.length > 0 && (
              <div className="border-danger/30 bg-danger-soft rounded-[10px] border px-3 py-2.5 text-xs leading-relaxed">
                <div className="text-danger mb-1 flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.75} />
                  {impact.dangerTitle ?? t("batch.dangerTitle")}
                </div>
                <ul className="text-ink-1 m-0 list-disc space-y-0.5 pl-4">
                  {impact.dangerPoints.map((point, index) => (
                    <li key={index}>{point}</li>
                  ))}
                </ul>
              </div>
            )}
            {impact.safePoints && impact.safePoints.length > 0 && (
              <div className="border-line-1 bg-surface-hover rounded-[10px] border px-3 py-2.5 text-xs leading-relaxed">
                <div className="text-info mb-1 flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} />
                  {impact.safeTitle ?? t("batch.safeTitle")}
                </div>
                <ul className="text-ink-1 m-0 list-disc space-y-0.5 pl-4">
                  {impact.safePoints.map((point, index) => (
                    <li key={index}>{point}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}
