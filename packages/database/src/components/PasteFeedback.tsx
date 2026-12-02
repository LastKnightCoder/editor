import { useEffect, useState, type RefObject } from "react";
import { Columns3, Scissors, TriangleAlert, Undo2 } from "lucide-react";
import { Button, Popover, cn } from "@tau/ui";
import useDatabaseStore from "../hooks/useDatabaseStore";
import { useDatabaseI18n } from "../i18n";
import type { PasteOverflow } from "../core/paste";

/** 结果条自动收起的时间 */
const RESULT_MS = 8000;

/** 剪贴板比右边的列宽时，在起点格子下方问新建列还是只粘贴放得下的列 */
export function PasteOverflowPrompt({
  rootRef,
  onResolve,
}: {
  rootRef: RefObject<HTMLElement | null>;
  onResolve: (overflow: PasteOverflow | null) => void;
}) {
  const { t } = useDatabaseI18n();
  const pending = useDatabaseStore(state => state.pendingPaste);
  const [choice, setChoice] = useState<PasteOverflow>("create");
  useEffect(() => setChoice("create"), [pending]);
  if (!pending) return null;
  const anchor = rootRef.current?.querySelector<HTMLElement>(
    `[data-cell="${CSS.escape(`${pending.start.rowId}:${pending.start.columnId}`)}"]`
  );
  const options: { id: PasteOverflow; icon: typeof Columns3; title: string; hint: string }[] = [
    {
      id: "create",
      icon: Columns3,
      title: t("paste.overflow.create", { count: pending.extraColumns }),
      hint: t("paste.overflow.createHint"),
    },
    {
      id: "truncate",
      icon: Scissors,
      title: t("paste.overflow.truncate", { count: pending.availableColumns }),
      hint: t("paste.overflow.truncateHint", { count: pending.extraColumns }),
    },
  ];
  return (
    <Popover
      anchor={anchor ?? null}
      open
      onOpenChange={open => !open && onResolve(null)}
      placement="bottom-start"
      arrow={false}
      className="w-[300px] p-3.5"
    >
      <div
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            onResolve(choice);
          }
        }}
      >
        <h5 className="text-tau-body text-ink-1 font-semibold">
          {t("paste.overflow.title", {
            total: pending.extraColumns + pending.availableColumns,
            available: pending.availableColumns,
          })}
        </h5>
        <p className="text-ink-2 text-tau-sm mt-1 mb-3">{t("paste.overflow.hint")}</p>
        <div className="flex flex-col gap-1.5">
          {options.map(option => (
            <button
              key={option.id}
              type="button"
              autoFocus={option.id === choice}
              onClick={() => setChoice(option.id)}
              className={cn(
                "flex items-start gap-2.5 rounded-[9px] px-2.5 py-2 text-left ring-inset",
                option.id === choice ? "ring-accent ring-[1.5px]" : "ring-line-1 ring-1"
              )}
            >
              <option.icon className="text-ink-2 mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
              <span className="flex flex-col">
                <span className="text-ink-1 font-medium">{option.title}</span>
                <span className="text-ink-3 text-tau-meta">{option.hint}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => onResolve(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" onClick={() => onResolve(choice)}>
            {t("paste.overflow.confirm")}
          </Button>
        </div>
      </div>
    </Popover>
  );
}

/** 粘贴结果：写了多少格、新增几行几列、几个值没能转换；下一次编辑或 8 秒后收起 */
export function PasteResultBar({ onShowMark }: { onShowMark: () => void }) {
  const { t } = useDatabaseI18n();
  const result = useDatabaseStore(state => state.pasteResult);
  const undo = useDatabaseStore(state => state.undo);
  const lastChange = useDatabaseStore(state => state.lastChange);
  const hasCheckedRows = useDatabaseStore(state => state.checkedRowIds.length > 0);
  const [shown, setShown] = useState<{ nonce: number; change: unknown } | null>(null);
  useEffect(() => {
    if (!result) {
      setShown(null);
      return;
    }
    setShown({ nonce: result.nonce, change: undefined });
    const timer = window.setTimeout(() => setShown(null), RESULT_MS);
    return () => window.clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (hasCheckedRows && result) setShown(null);
  }, [hasCheckedRows, result]);
  // 粘贴本身产生的那次变更之后，再有数据变更就收起
  useEffect(() => {
    setShown(current => {
      if (!current) return current;
      if (current.change === undefined) return { ...current, change: lastChange };
      return current.change === lastChange ? current : null;
    });
  }, [lastChange]);
  if (hasCheckedRows || !result || shown?.nonce !== result.nonce) return null;
  const added = [
    result.newRows ? t("paste.result.newRows", { count: result.newRows }) : "",
    result.newColumns ? t("paste.result.newColumns", { count: result.newColumns }) : "",
  ].filter(Boolean);
  return (
    <div className="bg-surface border-line-1 text-tau-sm absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-xl border py-2 pr-2.5 pl-3.5 whitespace-nowrap shadow-[var(--tau-shadow-float)]">
      <span className="text-tag-1">✓</span>
      <span className="text-ink-1">
        {t("paste.result.written", { count: result.written })}
        {added.length ? `，${added.join("、")}` : ""}
      </span>
      {result.invalid > 0 && (
        <>
          <span className="bg-line-1 h-4 w-px" />
          <span className="text-warn inline-flex items-center gap-1">
            <TriangleAlert className="size-3.5" />
            {t("paste.result.invalid", { count: result.invalid })}
          </span>
          <button type="button" className="text-accent-text px-1.5" onClick={onShowMark}>
            {t("paste.result.show")}
          </button>
        </>
      )}
      {result.skipped > 0 && (
        <span className="text-ink-3">{t("paste.result.skipped", { count: result.skipped })}</span>
      )}
      <span className="bg-line-1 h-4 w-px" />
      <button
        type="button"
        className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-7 items-center gap-1 rounded-lg px-2.5"
        onClick={() => {
          undo();
          setShown(null);
        }}
      >
        <Undo2 className="size-3.5" />
        {t("paste.result.undo")}
      </button>
    </div>
  );
}
