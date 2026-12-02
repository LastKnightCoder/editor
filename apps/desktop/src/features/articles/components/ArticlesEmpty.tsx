/**
 * 文章页空态，占满纸内滚动区并居中：
 * - 还没有文章：一叠纸线稿 + 三种开始方式（空白文章 / 创作模式 / 导入），整行可点；
 * - 筛选无结果：标出搜索词，按当前筛选给「清除搜索」「查看全部文章」出口。
 */

import type { LucideIcon } from "lucide-react";
import { ArrowRight, FileText, Import, PanelsLeftRight } from "lucide-react";
import { Button, cn } from "@tau/ui";
import { useArticlesI18n } from "../i18n";

export function ArticlesEmpty({
  onCreate,
  onCompose,
  onImport,
  disabled,
}: {
  onCreate(): void;
  onCompose(): void;
  onImport(): void;
  disabled?: boolean;
}) {
  const { t } = useArticlesI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-8 pb-10">
      <div className="my-auto flex w-full max-w-[400px] flex-col items-center pt-6">
        <BlankSheet />
        <p className="text-ink-1 text-[20px] font-semibold tracking-[-0.01em]">
          {t("empty.title")}
        </p>
        <p className="text-tau-meta text-ink-2 mt-1.5 text-center">{t("empty.hint")}</p>
        <div className="mt-6 flex w-full flex-col gap-1.5">
          <StartWay
            primary
            icon={FileText}
            title={t("create.blank")}
            hint={t("empty.blankHint")}
            onClick={onCreate}
            disabled={disabled}
          />
          <StartWay
            icon={PanelsLeftRight}
            title={t("create.compose")}
            hint={t("empty.composeHint")}
            onClick={onCompose}
            disabled={disabled}
          />
          <StartWay
            icon={Import}
            title={t("empty.import")}
            hint={t("empty.importHint")}
            onClick={onImport}
            disabled={disabled}
          />
        </div>
      </div>
    </div>
  );
}

export function ArticlesNoMatch({
  query,
  tag,
  onClearSearch,
  onShowAll,
}: {
  query: string;
  tag: string;
  onClearSearch(): void;
  onShowAll(): void;
}) {
  const { t } = useArticlesI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center">
      <p className="text-ink-1 text-[15px] font-semibold">
        {query
          ? t("empty.query", { query: "\uFFFC" })
              .split("\uFFFC")
              .flatMap((part, index) =>
                index === 0
                  ? [part]
                  : [
                      <mark
                        key={index}
                        className="bg-accent-soft text-accent-text rounded-[4px] px-1"
                      >
                        {query}
                      </mark>,
                      part,
                    ]
              )
          : t("empty.tag")}
      </p>
      {query && <p className="text-tau-meta text-ink-3">{t("empty.queryHint")}</p>}
      <div className="mt-3 flex gap-2">
        {query && (
          <Button variant="secondary" size="sm" onClick={onClearSearch}>
            {t("filter.clearSearch")}
          </Button>
        )}
        {tag && (
          <Button variant="secondary" size="sm" onClick={onShowAll}>
            {t("filter.showAll")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** 一叠待写的纸：上层纸是标题条 + 几行正文的线稿，下层纸错角垫底 */
function BlankSheet() {
  return (
    <div aria-hidden className="relative mb-7 h-[112px] w-[168px] -rotate-2">
      <div className="bg-surface border-line-1 absolute inset-0 translate-x-2 translate-y-1.5 rotate-[4deg] rounded-[10px] border" />
      <div className="bg-surface border-line-1 shadow-lift absolute inset-0 rounded-[10px] border">
        <span className="bg-accent absolute top-[22px] left-[18px] h-[7px] w-[70px] rounded-full opacity-55" />
        {[130, 118, 126, 72].map((width, index) => (
          <span
            key={index}
            className="bg-line-2 absolute left-[18px] h-1 rounded-full"
            style={{ top: 44 + index * 12, width }}
          />
        ))}
      </div>
    </div>
  );
}

function StartWay({
  icon: Icon,
  title,
  hint,
  primary,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  primary?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "group rounded-tau-md flex w-full items-center gap-3 border px-3.5 py-2.5 text-left transition-colors duration-150",
        "enabled:hover:bg-hover disabled:opacity-60",
        primary
          ? "border-[color-mix(in_srgb,var(--tau-accent)_40%,var(--tau-line-1))]"
          : "border-line-1"
      )}
    >
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-[9px]",
          primary ? "bg-accent-soft text-accent-text" : "bg-hover text-ink-2"
        )}
      >
        <Icon className="size-[15px]" strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="text-ink-1 block text-[13.5px] font-medium">{title}</span>
        <span className="text-ink-3 block truncate text-[12px]">{hint}</span>
      </span>
      <ArrowRight
        className="text-ink-3 group-enabled:group-hover:text-ink-2 size-[15px] shrink-0"
        strokeWidth={1.75}
      />
    </button>
  );
}
