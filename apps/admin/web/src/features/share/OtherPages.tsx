import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronDown, CloudOff, Flag, History, Pause, Play, Search } from "lucide-react";
import { Button, FilterPill, Input, Loading, Menu, Panel, Tag, cn } from "@tau/ui";
import type { AdminReportGroup, ReportReason } from "@tau/share-cloudflare/contracts";
import { formatBytes, formatShortTime, formatTime } from "../../components/format";
import { ErrorState, PageHeader, QueryState, SectionTitle } from "../../components/states";
import { BanSpaceDialog, DismissReportsDialog, UnbanSpaceDialog, UploadsDialog } from "./dialogs";
import { AUDIT_ACTION_LABELS, LIMIT_LABELS, REPORT_REASON_LABELS, formatDuration } from "./labels";
import { flatRows, useAudit, useLimits, useReports, useSpace } from "./queries";

const shareLink = (shareId: string) => `/share?id=${encodeURIComponent(shareId)}`;

function LoadMore({
  query,
}: {
  query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown };
}) {
  if (!query.hasNextPage) return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="self-center"
      loading={query.isFetchingNextPage}
      onClick={() => void query.fetchNextPage()}
    >
      加载更多
    </Button>
  );
}

// ── 举报队列 ──

const REPORT_STATES = { open: "待处理", resolved: "已处理", dismissed: "已驳回" } as const;
type ReportState = keyof typeof REPORT_STATES;
const REPORT_GRID = "grid grid-cols-[96px_minmax(0,1fr)_96px_56px_132px] items-center gap-3";

export function ReportsPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<ReportState>("open");
  const [reason, setReason] = useState<ReportReason | "all">("all");
  const [dismissing, setDismissing] = useState<AdminReportGroup | null>(null);
  const reports = useReports({ state, ...(reason === "all" ? {} : { reason }) });
  const rows = flatRows(reports.data);
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="举报" meta="同一分享的举报合并成一行，处理后整行离开待处理队列。" />
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(REPORT_STATES) as ReportState[]).map(key => (
          <FilterPill
            key={key}
            active={state === key}
            label={REPORT_STATES[key]}
            count={key === state && reports.data ? rows.length : undefined}
            onClick={() => setState(key)}
          />
        ))}
        <Menu
          align="end"
          trigger={
            <Button size="sm" className="ml-auto">
              类型：{reason === "all" ? "全部" : REPORT_REASON_LABELS[reason]}
              <ChevronDown size={13} className="text-ink-3" />
            </Button>
          }
        >
          <Menu.RadioGroup
            value={reason}
            onValueChange={value => setReason(value as typeof reason)}
          >
            <Menu.RadioItem value="all">全部</Menu.RadioItem>
            {(Object.keys(REPORT_REASON_LABELS) as ReportReason[]).map(key => (
              <Menu.RadioItem key={key} value={key}>
                {REPORT_REASON_LABELS[key]}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu>
      </div>
      {reports.isPending ? (
        <Loading minHeight={200} />
      ) : reports.isError && !reports.data ? (
        <ErrorState
          icon={Flag}
          title="举报读取失败"
          error={reports.error}
          onRetry={() => void reports.refetch()}
        />
      ) : (
        <div className="border-line-1 rounded-tau-md bg-surface border">
          <div
            className={cn(
              REPORT_GRID,
              "border-line-1 text-tau-micro text-ink-3 border-b px-3 py-2"
            )}
          >
            <span>分享 ID</span>
            <span>标题 · 最新说明</span>
            <span>类型</span>
            <span>次数</span>
            <span />
          </div>
          {rows.length === 0 ? (
            <p className="text-tau-sm text-ink-3 py-12 text-center">
              没有{REPORT_STATES[state]}的举报。
            </p>
          ) : (
            rows.map(row => (
              <div
                key={row.shareId}
                className={cn(
                  REPORT_GRID,
                  "border-line-1 text-tau-sm border-b px-3 py-2.5 last:border-b-0"
                )}
              >
                <span className="font-tau-mono text-tau-micro text-ink-2 truncate">
                  {row.shareId}
                </span>
                <span className="flex min-w-0 flex-col">
                  <b className="text-ink-1 truncate font-medium">
                    {row.title ??
                      (row.authorState === "cancelled" ? "（已被作者取消）" : "（无标题）")}
                  </b>
                  <span className="text-tau-micro text-ink-3 truncate">
                    {row.latestNote ? `「${row.latestNote}」` : "无说明"} ·{" "}
                    {formatShortTime(row.latestAt)}
                  </span>
                </span>
                <span className="text-ink-2">{REPORT_REASON_LABELS[row.topReason]}</span>
                <span className="text-ink-1 tabular-nums">{row.count}</span>
                <span className="flex justify-end gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => navigate(shareLink(row.shareId))}
                  >
                    查看
                  </Button>
                  {state === "open" && (
                    <Button size="sm" variant="ghost" onClick={() => setDismissing(row)}>
                      {row.authorState === "cancelled" ? "关闭" : "驳回"}
                    </Button>
                  )}
                </span>
              </div>
            ))
          )}
        </div>
      )}
      <LoadMore query={reports} />
      {dismissing && (
        <DismissReportsDialog
          key={dismissing.shareId}
          shareId={dismissing.shareId}
          title={dismissing.title}
          open
          onOpenChange={open => !open && setDismissing(null)}
        />
      )}
    </div>
  );
}

// ── 分享空间 ──

function SpaceDetail({ spaceId }: { spaceId: string }) {
  const navigate = useNavigate();
  const space = useSpace(spaceId);
  const [dialog, setDialog] = useState<"ban" | "unban" | null>(null);
  if (space.isPending) return <Loading minHeight={200} />;
  if (space.isError)
    return (
      <ErrorState
        icon={CloudOff}
        title="空间读取失败"
        error={space.error}
        onRetry={() => void space.refetch()}
      />
    );
  const data = space.data;
  const used = data.usage.usedBytes + data.usage.reservedBytes;
  const ratio = Math.min(1, used / Math.max(1, data.usage.quotaBytes));
  return (
    <Panel className="grid gap-x-8 gap-y-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h2 className="font-tau-mono text-tau-title text-ink-1 font-semibold break-all">
            {data.spaceId}
          </h2>
          <p className="text-tau-sm text-ink-3 flex items-center gap-2">
            创建于 {formatShortTime(data.createdAt)}
            <Tag color={data.state === "banned" ? "red" : "green"}>
              {data.state === "banned" ? "已封禁" : "正常"}
            </Tag>
          </p>
        </header>
        <div className="flex flex-col gap-1.5">
          <p className="text-tau-sm flex flex-wrap justify-between gap-x-3">
            <span className="text-ink-3">用量</span>
            <span className="text-ink-1 tabular-nums">
              {formatBytes(data.usage.usedBytes)} / {formatBytes(data.usage.quotaBytes)}
              {data.usage.reservedBytes > 0 && ` · 预占 ${formatBytes(data.usage.reservedBytes)}`} ·
              待回收 {formatBytes(data.usage.reclaimingBytes)}
            </span>
          </p>
          <div className="border-line-1 h-2 overflow-hidden rounded-full border">
            <div
              className={cn("h-full", data.usage.overQuota ? "bg-danger" : "bg-accent")}
              style={{ width: `${ratio * 100}%` }}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.state === "banned" ? (
            <Button onClick={() => setDialog("unban")}>解除封禁…</Button>
          ) : (
            <Button variant="danger-soft" onClick={() => setDialog("ban")}>
              封禁空间…
            </Button>
          )}
          <Button
            variant="ghost"
            onClick={() => navigate(`/share?spaceId=${encodeURIComponent(data.spaceId)}`)}
          >
            查看 {data.shareCount} 条分享
          </Button>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <SectionTitle>已授权设备 {data.devices.length}</SectionTitle>
        <ul className="border-line-1 rounded-tau-md border">
          {data.devices.map(device => (
            <li
              key={device.deviceId}
              className="border-line-1 text-tau-sm flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-3 py-2 last:border-b-0"
            >
              <span className="font-tau-mono text-tau-micro text-ink-2 min-w-0 break-all">
                {device.deviceId}
              </span>
              <span className="text-ink-3">
                首次 {formatShortTime(device.firstGrantedAt)} · 最近{" "}
                {formatShortTime(device.lastUsedAt)}
              </span>
              {device.restricted && (
                <Tag color="red" className="ml-auto">
                  已限制
                </Tag>
              )}
            </li>
          ))}
          {data.devices.length === 0 && (
            <li className="text-tau-sm text-ink-3 px-3 py-2">没有已授权设备。</li>
          )}
        </ul>
      </div>
      <BanSpaceDialog
        space={data}
        open={dialog === "ban"}
        onOpenChange={open => setDialog(open ? "ban" : null)}
      />
      <UnbanSpaceDialog
        space={data}
        open={dialog === "unban"}
        onOpenChange={open => setDialog(open ? "unban" : null)}
      />
    </Panel>
  );
}

export function SpacesPage() {
  const navigate = useNavigate();
  const { spaceId } = useParams();
  const [input, setInput] = useState(spaceId ?? "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = input.trim();
    if (value) navigate(`/share/spaces/${encodeURIComponent(value)}`);
  };
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="分享空间"
        meta="按空间 ID 查看用量、授权设备与封禁状态；也可以从分享详情进入。"
      />
      <form className="flex gap-2" onSubmit={submit}>
        <div className="min-w-0 flex-1">
          <Input
            lead={Search}
            value={input}
            placeholder="空间 ID"
            onChange={event => setInput(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={!input.trim()}>
          查看
        </Button>
      </form>
      {spaceId && <SpaceDetail key={spaceId} spaceId={spaceId} />}
    </div>
  );
}

// ── 处置记录 ──

export function AuditPage() {
  const [input, setInput] = useState("");
  const [target, setTarget] = useState("");
  const audit = useAudit(target);
  const rows = flatRows(audit.data);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="处置记录" meta="操作者、目标、动作、原因、时间。" />
      <form
        className="flex gap-2"
        onSubmit={event => {
          event.preventDefault();
          setTarget(input.trim());
        }}
      >
        <div className="min-w-0 flex-1">
          <Input
            lead={Search}
            clearable
            value={input}
            placeholder="按分享 ID 或空间 ID 筛选"
            onChange={event => {
              setInput(event.target.value);
              if (!event.target.value) setTarget("");
            }}
          />
        </div>
        <Button type="submit">筛选</Button>
      </form>
      {audit.isPending ? (
        <Loading minHeight={200} />
      ) : audit.isError && !audit.data ? (
        <ErrorState
          icon={History}
          title="处置记录读取失败"
          error={audit.error}
          onRetry={() => void audit.refetch()}
        />
      ) : rows.length === 0 ? (
        <p className="text-tau-sm text-ink-3 py-12 text-center">没有处置记录。</p>
      ) : (
        <ul className="border-line-1 rounded-tau-md bg-surface border">
          {rows.map(entry => (
            <li
              key={entry.id}
              className="border-line-1 text-tau-sm grid gap-x-4 gap-y-0.5 border-b px-4 py-2.5 last:border-b-0 md:grid-cols-[132px_minmax(0,1fr)] xl:grid-cols-[132px_minmax(0,14rem)_minmax(0,1fr)_minmax(0,10rem)]"
            >
              <time className="text-ink-3 text-tau-micro pt-0.5 tabular-nums">
                {formatTime(entry.at)}
              </time>
              <b className="text-ink-1 min-w-0 font-medium break-all">
                {AUDIT_ACTION_LABELS[entry.action] ?? entry.action} ·{" "}
                <span className="font-tau-mono">{entry.target}</span>
              </b>
              <span className="text-ink-2 min-w-0 break-words md:col-start-2 xl:col-start-auto">
                {[entry.reason, entry.note].filter(Boolean).join(" · ")}
              </span>
              <span className="text-ink-3 min-w-0 truncate md:col-start-2 xl:col-start-auto xl:text-right">
                @{entry.actor}
              </span>
            </li>
          ))}
        </ul>
      )}
      <LoadMore query={audit} />
    </div>
  );
}

// ── 限流与容量 ──

export function LimitsPage() {
  const limits = useLimits();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="限流与容量" meta="参数由分享服务集中维护；全站上传开关在顶部。" />
      <QueryState query={limits}>
        {limits.data && (
          <div className="flex flex-col gap-4">
            <Panel className="flex flex-wrap items-center gap-4">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <b className="text-tau-body text-ink-1 font-medium">
                  {limits.data.uploadsPaused ? "已暂停接收新上传" : "正在接收新上传"}
                </b>
                <span className="text-tau-sm text-ink-3">关闭后所有空间只能查看、取消和清理。</span>
              </div>
              <Button
                icon={limits.data.uploadsPaused ? Play : Pause}
                variant={limits.data.uploadsPaused ? "primary" : "danger-soft"}
                onClick={() => setOpen(true)}
              >
                {limits.data.uploadsPaused ? "恢复接收" : "暂停接收"}
              </Button>
            </Panel>
            <ul className="border-line-1 rounded-tau-md bg-surface grid overflow-hidden border lg:grid-cols-2">
              {Object.entries(limits.data.limits).map(([key, value]) => {
                const meta = LIMIT_LABELS[key];
                const shown =
                  meta?.unit === "bytes"
                    ? `${formatBytes(value)}（${value.toLocaleString()} 字节）`
                    : meta?.unit === "ms"
                      ? formatDuration(value)
                      : value.toLocaleString();
                return (
                  <li
                    key={key}
                    className="border-line-1 text-tau-sm -mb-px flex flex-wrap justify-between gap-x-4 border-b px-4 py-2.5 lg:odd:border-r"
                  >
                    <span className="text-ink-2">{meta?.label ?? key}</span>
                    <span className="text-ink-1 tabular-nums">{shown}</span>
                  </li>
                );
              })}
              <li className="border-line-1 text-tau-sm flex flex-wrap justify-between gap-x-4 border-t px-4 py-2.5 lg:col-span-2">
                <span className="text-ink-2">全站已用存储</span>
                <span className="text-ink-1 tabular-nums">
                  {formatBytes(limits.data.totalStoredBytes)} / 上限{" "}
                  {formatBytes(limits.data.totalStorageCapBytes)}
                </span>
              </li>
            </ul>
            <UploadsDialog
              key={String(limits.data.uploadsPaused)}
              paused={limits.data.uploadsPaused}
              open={open}
              onOpenChange={setOpen}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
