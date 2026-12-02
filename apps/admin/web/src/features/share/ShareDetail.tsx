import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Ban, CircleCheck, CircleSlash, CloudOff, ExternalLink, Image, Puzzle } from "lucide-react";
import { Button, Loading, Panel, Tag, cn } from "@tau/ui";
import type { AdminShareDetail } from "@tau/share-cloudflare/contracts";
import { formatBytes, formatShortTime } from "../../components/format";
import { ErrorState, SectionTitle } from "../../components/states";
import { DisableShareDialog, RestoreShareDialog } from "./dialogs";
import {
  AUDIT_ACTION_LABELS,
  CONTENT_TYPE_LABELS,
  REPORT_REASON_LABELS,
  currentState,
  publicUrl,
} from "./labels";
import { useShare } from "./queries";

function Block({
  title,
  extra,
  children,
}: {
  title: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel pad="compact" className="flex flex-col gap-2.5">
      <SectionTitle extra={extra}>{title}</SectionTitle>
      {children}
    </Panel>
  );
}

function StateRow({
  label,
  value,
  note,
  bad,
}: {
  label: string;
  value: string;
  note?: string;
  bad?: boolean;
}) {
  return (
    <div className="text-tau-sm flex items-center gap-3">
      <span className="text-ink-3 w-[64px] shrink-0">{label}</span>
      <span className={cn("font-medium", bad ? "text-danger" : "text-ink-1")}>{value}</span>
      {note && <span className="text-ink-3 text-tau-micro ml-auto">{note}</span>}
    </div>
  );
}

/** 受控预览：只渲染服务端给出的纯文本段落与块占位，不运行插件、不渲染 HTML */
function Preview({ share }: { share: AdminShareDetail }) {
  return (
    <div className="border-line-1 rounded-tau-md flex max-h-[360px] flex-col gap-2 overflow-y-auto border px-4 py-3">
      <h5 className="text-tau-body text-ink-1 font-semibold">{share.title}</h5>
      {share.preview.length === 0 && <p className="text-tau-sm text-ink-3">正文为空。</p>}
      {share.preview.map((block, index) =>
        block.kind === "text" ? (
          <p
            key={index}
            className="text-tau-sm text-ink-1 leading-[1.75] break-words whitespace-pre-wrap"
          >
            {block.text}
          </p>
        ) : (
          <p
            key={index}
            className="border-line-1 rounded-tau-sm text-tau-sm text-ink-2 flex items-center gap-2 border border-dashed px-2.5 py-1.5"
          >
            {block.kind === "image" ? <Image size={14} /> : <Puzzle size={14} />}
            {block.kind === "image"
              ? `${block.label} · ${formatBytes(block.bytes)} · 平台托管`
              : `插件块：${block.label} · 未运行`}
          </p>
        )
      )}
    </div>
  );
}

function Content({ share }: { share: AdminShareDetail }) {
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<"disable" | "restore" | null>(null);
  const current = currentState(share);
  const events = [
    ...share.reports.map(report => ({
      id: report.id,
      at: report.createdAt,
      title: `举报 · ${REPORT_REASON_LABELS[report.reason]}`,
      detail: report.note ? `「${report.note}」` : "无说明",
    })),
    ...share.audit.map(entry => ({
      id: entry.id,
      at: entry.at,
      title: `${AUDIT_ACTION_LABELS[entry.action] ?? entry.action}`,
      detail: [`@${entry.actor}`, entry.reason, entry.note].filter(Boolean).join(" · "),
    })),
  ].sort((a, b) => b.at - a.at);
  return (
    <div className="flex flex-col gap-3">
      <header className="flex flex-col gap-1">
        <h2 className="text-tau-title text-ink-1 font-semibold break-words">{share.title}</h2>
        <p className="text-tau-micro text-ink-3 font-tau-mono">
          {share.shareId} · {CONTENT_TYPE_LABELS[share.contentType]} · 修订 #{share.revision}
        </p>
      </header>
      <Block title="状态">
        <StateRow
          label="作者"
          value={share.authorState === "active" ? "分享中" : "已取消"}
          note={`${formatShortTime(share.updatedAt)} 更新`}
          bad={share.authorState === "cancelled"}
        />
        <StateRow
          label="平台许可"
          value={share.moderation === "allowed" ? "允许" : "停用"}
          bad={share.moderation === "disabled"}
        />
        <StateRow
          label="空间"
          value={share.spaceState === "active" ? "正常" : "已封禁"}
          bad={share.spaceState === "banned"}
        />
        <p
          className={cn(
            "border-line-1 text-tau-sm flex items-center gap-1.5 border-t pt-2.5 font-medium",
            share.publiclyVisible ? "text-ok" : "text-ink-2"
          )}
        >
          {share.publiclyVisible ? <CircleCheck size={14} /> : <CircleSlash size={14} />}
          {share.publiclyVisible ? "当前公开可访问" : `当前不可访问 · ${current.label}`}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {share.moderation === "allowed" ? (
            <Button size="sm" variant="danger-soft" icon={Ban} onClick={() => setDialog("disable")}>
              停止公开…
            </Button>
          ) : (
            <Button size="sm" icon={CircleCheck} onClick={() => setDialog("restore")}>
              恢复许可…
            </Button>
          )}
          <Button
            size="sm"
            icon={ExternalLink}
            onClick={() => window.open(publicUrl(share.shareId), "_blank", "noopener,noreferrer")}
          >
            在公开页打开
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => navigate(`/share/spaces/${encodeURIComponent(share.spaceId)}`)}
          >
            查看空间
          </Button>
        </div>
      </Block>
      <Block title="受控预览 · 不运行插件">
        <Preview share={share} />
      </Block>
      <Block title="来源">
        <dl className="text-tau-sm grid grid-cols-[72px_1fr] gap-x-3 gap-y-1.5">
          <dt className="text-ink-3">空间</dt>
          <dd className="text-ink-1">
            <span className="font-tau-mono">{share.spaceId}</span> ·{" "}
            {formatBytes(share.spaceUsage.usedBytes)} / {formatBytes(share.spaceUsage.quotaBytes)}
          </dd>
          <dt className="text-ink-3">创建</dt>
          <dd className="text-ink-1">
            {formatShortTime(share.createdAt)} · 设备{" "}
            <span className="font-tau-mono">{share.createdByDevice}</span>
          </dd>
          <dt className="text-ink-3">最近更新</dt>
          <dd className="text-ink-1">
            {formatShortTime(share.updatedAt)} · 设备{" "}
            <span className="font-tau-mono">{share.updatedByDevice}</span>
          </dd>
          <dt className="text-ink-3">资源</dt>
          <dd className="text-ink-1">
            正文 {formatBytes(share.resources.snapshotBytes)} · 图片 {share.resources.images} 张{" "}
            {formatBytes(share.resources.imageBytes)} · 自定义插件 {share.resources.customPlugins}{" "}
            个
          </dd>
        </dl>
      </Block>
      <Block title={`举报 ${share.reports.length} · 处置记录`}>
        {events.length === 0 ? (
          <p className="text-tau-sm text-ink-3">没有举报与处置记录。</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {events.map(event => (
              <li key={event.id} className="text-tau-sm flex gap-3">
                <time className="text-ink-3 text-tau-micro w-[76px] shrink-0 pt-0.5 tabular-nums">
                  {formatShortTime(event.at)}
                </time>
                <div className="flex min-w-0 flex-col">
                  <b className="text-ink-1 font-medium">{event.title}</b>
                  <span className="text-ink-2 break-words">{event.detail}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Block>
      <DisableShareDialog
        share={share}
        open={dialog === "disable"}
        onOpenChange={open => setDialog(open ? "disable" : null)}
      />
      <RestoreShareDialog
        share={share}
        open={dialog === "restore"}
        onOpenChange={open => setDialog(open ? "restore" : null)}
      />
    </div>
  );
}

export function ShareDetail({ shareId }: { shareId: string | null }) {
  const detail = useShare(shareId);
  if (!shareId)
    return <p className="text-tau-sm text-ink-3 py-16 text-center">在左侧选择一条分享。</p>;
  if (detail.isPending) return <Loading minHeight={240} />;
  if (detail.isError)
    return (
      <ErrorState
        icon={CloudOff}
        title="分享读取失败"
        error={detail.error}
        onRetry={() => void detail.refetch()}
      />
    );
  return <Content key={detail.data.shareId} share={detail.data} />;
}

export function ShareStateTag({ row }: { row: Parameters<typeof currentState>[0] }) {
  const state = currentState(row);
  return <Tag color={state.color}>{state.label}</Tag>;
}
