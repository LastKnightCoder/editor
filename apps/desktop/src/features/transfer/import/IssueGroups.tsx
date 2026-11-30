/**
 * 按类型分组的提醒：每组一行影响说明，展开后逐条列出来源与原始地址，组内 100 条一页。
 * 检查后的结果页与设置里的导入记录共用。
 */

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button, cn } from "@tau/ui";
import type { ImportIssue } from "@tau/content-import";
import { groupIssues, type IssueGroup } from "./issues";
import { useImportText } from "./useImportText";

const PAGE = 100;

function Group({ group, defaultOpen }: { group: IssueGroup; defaultOpen: boolean }) {
  const { t, number, count } = useImportText();
  const [open, setOpen] = useState(defaultOpen);
  const [page, setPage] = useState(0);
  const pages = Math.ceil(group.items.length / PAGE);
  const effect = group.kind === "other" ? "" : t(`issue.${group.kind}.effect`);
  return (
    <div className="bg-hover rounded-[10px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
      >
        <ChevronRight
          className={cn("text-ink-3 size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          strokeWidth={2}
        />
        <span className="min-w-0">
          <b className="text-ink-1 block">{t(`issue.${group.kind}`)}</b>
          {effect && <span className="text-ink-3 text-tau-meta block">{effect}</span>}
        </span>
        <span className="text-ink-3 text-tau-meta ml-auto shrink-0 tabular-nums">
          {group.paths > 0 && group.kind !== "other"
            ? `${count("count.docs", group.paths)} · ${count("count.items", group.items.length)}`
            : count("count.items", group.items.length)}
        </span>
      </button>
      {open && (
        <div className="text-ink-2 text-tau-meta flex flex-col gap-0.5 pr-3 pb-2.5 pl-[34px]">
          {group.items.slice(page * PAGE, (page + 1) * PAGE).map((issue, index) => (
            <div key={index} className="break-all">
              {issue.path && <span className="font-tau-mono text-ink-1">{issue.path}</span>}
              {issue.path && "："}
              {issue.detail}
            </div>
          ))}
          {pages > 1 && (
            <div className="mt-1.5 flex items-center gap-2">
              <Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                {t("common.previousPage")}
              </Button>
              <span className="tabular-nums">
                {number(page + 1)} / {number(pages)}
              </span>
              <Button size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                {t("common.nextPage")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function IssueGroups({ issues }: { issues: readonly ImportIssue[] }) {
  const groups = groupIssues(issues);
  if (!groups.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {groups.map((group, index) => (
        <Group key={group.kind} group={group} defaultOpen={index === 0 && groups.length === 1} />
      ))}
    </div>
  );
}
