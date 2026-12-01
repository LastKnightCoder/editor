import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ChevronDown, Flag, Search, X } from "lucide-react";
import { Button, IconButton, Input, Loading, Menu, cn } from "@tau/ui";
import type { AdminShareFilter, AdminShareRow } from "@tau/share-cloudflare/contracts";
import { formatShortTime } from "../../components/format";
import { ErrorState, PageHeader } from "../../components/states";
import { useDebouncedValue } from "../../components/useDebouncedValue";
import { REPORT_REASON_LABELS, recognizeShareId } from "./labels";
import { ShareDetail, ShareStateTag } from "./ShareDetail";
import { flatRows, useShares } from "./queries";

type StateFilter = NonNullable<AdminShareFilter["state"]> | "all";
const STATE_LABELS: Record<StateFilter, string> = {
  all: "全部",
  public: "公开中",
  disabled: "平台停用",
  cancelled: "作者已取消",
};
const UPDATED_LABELS = {
  all: "不限",
  "1": "近 24 小时",
  "7": "近 7 天",
  "30": "近 30 天",
} as const;
type UpdatedFilter = keyof typeof UPDATED_LABELS;

const GRID = "grid grid-cols-[96px_minmax(0,1fr)_96px_92px_84px] items-center gap-3";

function Row({
  row,
  active,
  onSelect,
}: {
  row: AdminShareRow;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active || undefined}
      className={cn(
        GRID,
        "border-line-1 text-tau-sm w-full border-b px-3 py-2.5 text-left transition-colors last:border-b-0",
        active ? "bg-selected" : "hover:bg-hover"
      )}
    >
      <span className="font-tau-mono text-tau-micro text-ink-2 truncate">{row.shareId}</span>
      <span className="flex min-w-0 flex-col">
        <b className="text-ink-1 truncate font-medium">{row.title}</b>
        <span className="text-tau-micro text-ink-3 truncate">
          空间 {row.spaceId.slice(0, 10)}… · {row.spaceShareCount} 条分享
        </span>
      </span>
      <span>
        <ShareStateTag row={row} />
      </span>
      <span className="text-ink-2 tabular-nums">{formatShortTime(row.updatedAt)}</span>
      <span className={row.openReports ? "text-danger" : "text-ink-3"}>
        {row.openReports
          ? `${row.openReports} · ${row.topReportReason ? REPORT_REASON_LABELS[row.topReportReason] : ""}`
          : "—"}
      </span>
    </button>
  );
}

export function SharesPage() {
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("id");
  const spaceId = params.get("spaceId") ?? "";
  const [query, setQuery] = useState("");
  const [state, setState] = useState<StateFilter>("all");
  const [reported, setReported] = useState(false);
  const [updated, setUpdated] = useState<UpdatedFilter>("all");
  const debounced = useDebouncedValue(query.trim(), 300);
  const recognized = recognizeShareId(query);
  const filter: Omit<AdminShareFilter, "cursor"> = {
    ...(debounced ? { query: debounced } : {}),
    ...(state !== "all" ? { state } : {}),
    ...(reported ? { reported: true } : {}),
    // 按小时取整，避免每次渲染生成新的查询键
    ...(updated !== "all"
      ? {
          updatedAfter:
            Math.floor(Date.now() / 3_600_000) * 3_600_000 - Number(updated) * 86_400_000,
        }
      : {}),
    ...(spaceId ? { spaceId } : {}),
  };
  const list = useShares(filter);
  const rows = flatRows(list.data);
  const update = (key: string, value: string | null) =>
    setParams(current => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  // 粘贴的链接唯一命中时直接打开详情
  const autoSelected =
    recognized && rows.length === 1 && rows[0].shareId === recognized ? recognized : null;
  const activeId = selectedId ?? autoSelected;

  return (
    <div>
      <PageHeader
        title="分享"
        meta="检索支持完整链接、分享 ID、标题关键词或空间 ID；完整交互页只在新标签的公开页查看。"
      />
      <div className="flex items-start gap-6">
        <section className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Input
              lead={Search}
              clearable
              value={query}
              placeholder="粘贴举报链接，或输入分享 ID、标题、空间 ID"
              onChange={event => setQuery(event.target.value)}
            />
            {recognized && (
              <span className="text-tau-micro text-accent-text">已识别为分享 ID {recognized}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Menu
              trigger={
                <Button size="sm">
                  状态：{STATE_LABELS[state]}
                  <ChevronDown size={13} className="text-ink-3" />
                </Button>
              }
            >
              <Menu.RadioGroup
                value={state}
                onValueChange={value => setState(value as StateFilter)}
              >
                {(Object.keys(STATE_LABELS) as StateFilter[]).map(key => (
                  <Menu.RadioItem key={key} value={key}>
                    {STATE_LABELS[key]}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu>
            <Button
              size="sm"
              icon={Flag}
              variant={reported ? "soft" : "secondary"}
              aria-pressed={reported}
              onClick={() => setReported(!reported)}
            >
              有举报
            </Button>
            <Menu
              trigger={
                <Button size="sm">
                  更新时间：{UPDATED_LABELS[updated]}
                  <ChevronDown size={13} className="text-ink-3" />
                </Button>
              }
            >
              <Menu.RadioGroup
                value={updated}
                onValueChange={value => setUpdated(value as UpdatedFilter)}
              >
                {(Object.keys(UPDATED_LABELS) as UpdatedFilter[]).map(key => (
                  <Menu.RadioItem key={key} value={key}>
                    {UPDATED_LABELS[key]}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu>
            {spaceId && (
              <span className="border-line-1 text-tau-sm text-ink-2 inline-flex h-7 items-center gap-1.5 rounded-full border pr-1 pl-2.5">
                空间 <span className="font-tau-mono">{spaceId.slice(0, 12)}</span>
                <IconButton
                  aria-label="清除空间筛选"
                  className="size-5"
                  onClick={() => update("spaceId", null)}
                >
                  <X size={12} />
                </IconButton>
              </span>
            )}
          </div>
          {list.isPending ? (
            <Loading minHeight={200} />
          ) : list.isError && !list.data ? (
            <ErrorState
              icon={Search}
              title="分享读取失败"
              error={list.error}
              onRetry={() => void list.refetch()}
            />
          ) : (
            <div className="border-line-1 rounded-tau-md bg-surface border">
              <div
                className={cn(GRID, "border-line-1 text-tau-micro text-ink-3 border-b px-3 py-2")}
              >
                <span>分享 ID</span>
                <span>标题 · 空间</span>
                <span>当前</span>
                <span>更新</span>
                <span>举报</span>
              </div>
              {rows.length === 0 ? (
                <p className="text-tau-sm text-ink-3 py-12 text-center">没有匹配的分享。</p>
              ) : (
                rows.map(row => (
                  <Row
                    key={row.shareId}
                    row={row}
                    active={row.shareId === activeId}
                    onSelect={() => update("id", row.shareId)}
                  />
                ))
              )}
            </div>
          )}
          <div className="text-tau-micro text-ink-3 flex items-center gap-3">
            <span>{rows.length} 条</span>
            <span>按更新时间倒序</span>
            {list.hasNextPage && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                加载更多
              </Button>
            )}
          </div>
        </section>
        <aside className="w-[400px] shrink-0">
          <ShareDetail shareId={activeId} />
        </aside>
      </div>
    </div>
  );
}
