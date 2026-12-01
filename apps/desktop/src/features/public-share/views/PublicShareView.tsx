/**
 * 公开分享页（侧栏「分享」组）：当前资料库已授权空间的全部分享（服务端事实，本机只缓存）、
 * 用量、设备关联与空间合并。本机找不到原文的分享仍可打开、复制和取消，但不能更新。
 * 外壳为一整张纸（同 MCP / 发布页）。
 */
import { Fragment, useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  CloudOff,
  CloudUpload,
  Copy,
  ExternalLink,
  FileQuestion,
  FileText,
  Globe,
  HardDrive,
  History,
  Info,
  KeyRound,
  Link2Off,
  MoreHorizontal,
  RefreshCw,
  Search,
  ShieldOff,
  WifiOff,
} from "lucide-react";
import {
  Button,
  ConfirmDialog,
  FadeScroll,
  IconButton,
  Input,
  Menu,
  Panel,
  Spinner,
  cn,
  toast,
} from "@tau/ui";
import { openExternal } from "@/commands/extra";
import { getProjectItemById } from "@/commands/project";
import { openPage } from "@/services/page-navigation";
import type { PublicShareOverview, PublicShareRow } from "@/types/public-share";
import { formatShareBytes, formatShareDate, formatShareTime } from "../format";
import { usePublicShareI18n, type PublicShareT } from "../i18n";
import {
  useCancelPublicShare,
  usePublicShareDevices,
  usePublicShareOverview,
  usePublicSharePendingPairings,
} from "../queries";
import { CancelImpact } from "./PublicShareDialog";
import { usePublicShareDialog } from "./PublicShareEntry";
import { PairingDialog } from "./PairingDialog";
import {
  ApprovePairingDialog,
  DevicesDialog,
  MergeDialog,
  ShareUsageDialog,
  UsageDetailDialog,
} from "./SpaceDialogs";
import { Chip, Notice, ShareIcon, UsageMeter, copyShareUrl } from "./parts";

type Filter = "all" | "public" | "disabled" | "cancelled";

const rowState = (row: PublicShareRow): Exclude<Filter, "all"> | "reclaiming" =>
  row.authorState === "cancelled"
    ? row.reclaiming
      ? "reclaiming"
      : "cancelled"
    : row.moderation.state === "disabled"
      ? "disabled"
      : "public";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function openOriginal(row: PublicShareRow) {
  const local = row.local;
  if (!local) return;
  try {
    if (local.kind === "article") openPage("article-detail", { id: local.id });
    else if (local.kind === "card") openPage("card-detail", { id: local.id });
    else
      void getProjectItemById(local.id).then(item => {
        const projectId = item?.projects[0];
        if (projectId) openPage("project-detail", { id: projectId, itemId: local.id });
      });
  } catch (error) {
    toast.show("error", errorText(error));
  }
}

export function PublicShareView() {
  const { t } = usePublicShareI18n();
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-none flex-col px-8 pt-5">
          <h1 className="text-tau-title-lg flex h-10 items-center font-semibold tracking-[-0.01em]">
            {t("page.title")}
          </h1>
          <p className="text-tau-meta text-ink-2 mt-1 px-0.5 pb-3">{t("page.description")}</p>
        </div>
        <FadeScroll className="mb-4 min-h-0 flex-1 pt-3 pr-[26px] pb-2 pl-8">
          <ShareManager />
        </FadeScroll>
      </div>
    </div>
  );
}

function ShareManager() {
  const { t, locale } = usePublicShareI18n();
  const [viewSourceId, setViewSourceId] = useState<string | undefined>(undefined);
  const query = usePublicShareOverview(viewSourceId);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [pairing, setPairing] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState<
    PublicShareOverview["otherSources"][number] | null
  >(null);
  const [cancelRow, setCancelRow] = useState<PublicShareRow | null>(null);
  const [usageRow, setUsageRow] = useState<PublicShareRow | null>(null);
  const publish = usePublicShareDialog();
  const cancel = useCancelPublicShare();
  const overview = query.data;
  const ready = overview?.state === "ready" || overview?.state === "offline";
  const devices = usePublicShareDevices(overview?.spaceId ?? null, overview?.state === "ready");
  const pending = usePublicSharePendingPairings(
    overview?.spaceId ?? null,
    overview?.state === "ready"
  );
  const bytes = (value: number) => formatShareBytes(value, locale);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (overview?.shares ?? [])
      .filter(row => !needle || row.title.toLowerCase().includes(needle))
      .filter(row => {
        if (filter === "all") return true;
        const state = rowState(row);
        return filter === "cancelled"
          ? state === "cancelled" || state === "reclaiming"
          : state === filter;
      })
      .sort((left, right) => right.publishedAt - left.publishedAt);
  }, [filter, overview?.shares, search]);

  if (query.isPending)
    return (
      <div className="grid place-items-center py-16">
        <Spinner />
      </div>
    );
  if (query.error || !overview)
    return (
      <Empty icon={CloudOff} title={t("list.errorTitle")} detail={errorText(query.error)}>
        <Button onClick={() => void query.refetch()}>{t("action.retry")}</Button>
      </Empty>
    );

  const offline = overview.state === "offline";
  const otherDevices = (devices.data ?? []).filter(device => !device.current).length;

  return (
    <div className="space-y-4">
      {!overview.current && (
        <Notice
          icon={History}
          title={t("other.viewing")}
          actions={
            <Button size="sm" onClick={() => setViewSourceId(undefined)}>
              {t("action.backToCurrent")}
            </Button>
          }
        >
          {t("other.viewingDetail")}
        </Notice>
      )}

      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-tau-meta text-ink-3">
            {t("list.library", { name: overview.libraryName })}
            {overview.state === "ready" && devices.data && (
              <>
                {" · "}
                {otherDevices > 0 ? t("list.devices", { count: otherDevices }) : t("list.onlyThis")}
                {" · "}
                <button
                  type="button"
                  className="text-accent-text hover:underline"
                  onClick={() => setDevicesOpen(true)}
                >
                  {t("action.devices")}
                </button>
              </>
            )}
          </div>
        </div>
        {ready && overview.usage && (
          <div className="w-[300px] max-w-full">
            <UsageMeter
              usage={overview.usage}
              extra={
                <button
                  type="button"
                  className="text-accent-text ml-auto hover:underline"
                  onClick={() => setUsageOpen(true)}
                >
                  {t("action.usageDetail")}
                </button>
              }
            />
          </div>
        )}
      </div>

      {(pending.data ?? []).map(request => (
        <ApprovePairingDialog
          key={request.pairingId}
          spaceId={overview.spaceId!}
          request={request}
        />
      ))}

      {offline && (
        <Notice icon={WifiOff}>
          {t("list.offline", {
            time: overview.fetchedAt ? formatShareTime(overview.fetchedAt, locale) : "—",
          })}
        </Notice>
      )}
      {ready && overview.usage?.overQuota && (
        <Notice
          tone="danger"
          icon={HardDrive}
          title={t("list.overQuota", {
            used: bytes(overview.usage.usedBytes),
            quota: bytes(overview.usage.quotaBytes),
          })}
        >
          {t("list.overQuotaDetail")}
        </Notice>
      )}
      {ready && overview.spaceState === "banned" && (
        <Notice tone="danger" icon={ShieldOff} title={t("banned.title")}>
          {t("banned.manageDetail")}
        </Notice>
      )}
      {overview.unconfirmed.length > 0 && (
        <Notice
          tone="warn"
          icon={CloudOff}
          title={t("list.unconfirmed", { count: overview.unconfirmed.length })}
        >
          {overview.unconfirmed.map(item => item.title).join("、")}
        </Notice>
      )}
      {overview.otherSources.map(source => (
        <Notice
          key={source.sourceId}
          icon={History}
          title={
            source.shareCount === null
              ? t("other.titleUnknown")
              : t("other.title", { count: source.shareCount })
          }
          actions={
            <>
              <Button size="sm" onClick={() => setViewSourceId(source.sourceId)}>
                {t("action.view")}
              </Button>
              {overview.state === "ready" && (
                <Button size="sm" onClick={() => setMergeSource(source)}>
                  {t("action.mergeEllipsis")}
                </Button>
              )}
            </>
          }
        >
          {t("other.detail")}
        </Notice>
      ))}

      {overview.state === "unlinked" && (
        <Empty icon={Globe} title={t("list.emptyTitle")} detail={t("list.emptyDetail")}>
          <Button variant="ghost" onClick={() => setPairing(true)}>
            {t("list.linkOther")}
          </Button>
        </Empty>
      )}
      {overview.state === "pairing" && overview.pairing && (
        <Notice
          tone="warn"
          icon={KeyRound}
          title={t("pairing.pendingTitle", { code: overview.pairing.code })}
          actions={
            <Button size="sm" variant="primary" onClick={() => setPairing(true)}>
              {t("action.linkDevice")}
            </Button>
          }
        >
          {t("pairing.needDetail", { library: overview.libraryName })}
        </Notice>
      )}
      {overview.state === "needs-pairing" && (
        <Notice
          tone="warn"
          icon={KeyRound}
          title={t("pairing.needTitle")}
          actions={
            overview.current && (
              <Button size="sm" variant="primary" onClick={() => setPairing(true)}>
                {t("action.linkDevice")}
              </Button>
            )
          }
        >
          {t("pairing.needDetail", { library: overview.libraryName })}
        </Notice>
      )}
      {overview.state === "revoked" && (
        <Notice
          tone="danger"
          icon={ShieldOff}
          title={t("list.revokedTitle")}
          actions={
            overview.current && (
              <Button size="sm" onClick={() => setPairing(true)}>
                {t("action.relink")}
              </Button>
            )
          }
        >
          {t("list.revokedDetail")}
        </Notice>
      )}
      {overview.state === "error" && (
        <Empty
          icon={CloudOff}
          title={t("list.errorTitle")}
          detail={overview.error?.message ?? t("list.errorDetail")}
        >
          <Button onClick={() => void query.refetch()}>{t("action.retry")}</Button>
        </Empty>
      )}

      {ready && (
        <Panel className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center gap-2 px-3 pt-3 pb-2">
            <div className="relative w-[260px] max-w-full">
              <Search
                className="text-ink-3 pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
                strokeWidth={1.75}
              />
              <Input
                value={search}
                onChange={event => setSearch(event.currentTarget.value)}
                placeholder={t("list.search")}
                aria-label={t("list.search")}
                className="pl-8"
              />
            </div>
            <Menu
              trigger={
                <Button size="sm" aria-label={t("list.filter")}>
                  {t(`filter.${filter}`)}
                  <ChevronDown className="size-3.5" strokeWidth={1.75} />
                </Button>
              }
            >
              <Menu.RadioGroup value={filter} onValueChange={value => setFilter(value as Filter)}>
                {(["all", "public", "disabled", "cancelled"] as const).map(value => (
                  <Menu.RadioItem key={value} value={value}>
                    {t(`filter.${value}`)}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu>
            <span className="flex-1" />
            {overview.fetchedAt && (
              <span className="text-tau-meta text-ink-3">
                {t("list.fetchedAt", {
                  time: formatShareTime(overview.fetchedAt, locale),
                })}
              </span>
            )}
            <IconButton
              title={t("action.refresh")}
              aria-label={t("action.refresh")}
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw
                className={cn("size-[15px]", query.isFetching && "animate-spin")}
                strokeWidth={1.75}
              />
            </IconButton>
          </div>
          {overview.shares.length === 0 ? (
            <Empty icon={Globe} title={t("list.emptyTitle")} detail={t("list.emptyDetail")} />
          ) : (
            <div role="table" aria-label={t("list.title")} className="border-line-2 border-t">
              <div
                role="row"
                className="text-ink-3 grid min-h-[30px] grid-cols-[minmax(0,1fr)_76px_96px_40px] items-center gap-3 px-3 text-[11.5px] md:grid-cols-[minmax(0,1fr)_84px_108px_128px_72px_96px]"
              >
                <span role="columnheader">{t("list.col.title")}</span>
                <span role="columnheader">{t("list.col.type")}</span>
                <span role="columnheader">{t("list.col.state")}</span>
                <span role="columnheader" className="hidden md:block">
                  {t("list.col.published")}
                </span>
                <span role="columnheader" className="hidden md:block">
                  {t("list.col.exclusive")}
                </span>
                <span role="columnheader" />
              </div>
              {rows.map(row => (
                <ShareRowView
                  key={row.shareId}
                  row={row}
                  t={t}
                  locale={locale}
                  offline={offline}
                  onUpdate={() =>
                    row.local && publish.open({ kind: row.local.kind, id: row.local.id })
                  }
                  onCancel={() => setCancelRow(row)}
                  onUsage={() => setUsageRow(row)}
                />
              ))}
              {rows.length === 0 && (
                <p className="text-tau-meta text-ink-3 px-3 py-6 text-center">
                  {t("list.noMatch")}
                </p>
              )}
            </div>
          )}
        </Panel>
      )}

      {publish.dialog}
      <PairingDialog open={pairing} onOpenChange={setPairing} onLinked={() => setPairing(false)} />
      {overview.spaceId && (
        <DevicesDialog
          open={devicesOpen}
          onOpenChange={setDevicesOpen}
          spaceId={overview.spaceId}
        />
      )}
      {overview.usage && (
        <UsageDetailDialog
          open={usageOpen}
          onOpenChange={setUsageOpen}
          usage={overview.usage}
          snapshotCount={overview.shares.filter(row => row.authorState === "active").length}
        />
      )}
      <ShareUsageDialog row={usageRow} onClose={() => setUsageRow(null)} />
      {mergeSource && overview.usage && (
        <MergeDialog
          open
          onOpenChange={open => !open && setMergeSource(null)}
          source={mergeSource}
          current={{
            libraryName: overview.libraryName,
            count: overview.shares.filter(row => row.authorState === "active").length,
            usedBytes: overview.usage.usedBytes,
            quotaBytes: overview.usage.quotaBytes,
          }}
        />
      )}
      {cancelRow && (
        <ConfirmDialog
          open
          onOpenChange={open => !open && setCancelRow(null)}
          danger
          title={t("cancel.title", { title: cancelRow.title })}
          description={
            <CancelImpact
              t={t}
              url={cancelRow.url}
              exclusiveBytes={cancelRow.exclusiveBytes}
              bytes={bytes}
            />
          }
          confirmText={t("action.cancelShare")}
          cancelText={t("action.keep")}
          onConfirm={async () => {
            try {
              await cancel.mutateAsync({
                viewSourceId: overview.current ? "" : overview.sourceId,
                shareId: cancelRow.shareId,
                revision: cancelRow.revision,
              });
              toast.show("success", t("toast.cancelled"));
              setCancelRow(null);
            } catch (error) {
              toast.show("error", errorText(error));
            }
          }}
        />
      )}
    </div>
  );
}

function Empty({
  icon: Icon,
  title,
  detail,
  children,
}: {
  icon: typeof Globe;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <div className="text-ink-2 px-4 py-12 text-center">
      <Icon className="text-ink-3 mx-auto mb-2 size-7" strokeWidth={1.5} aria-hidden />
      <h4 className="text-tau-body text-ink-1 font-medium">{title}</h4>
      {detail && <p className="text-tau-meta mx-auto mt-1 max-w-[380px]">{detail}</p>}
      {children && <div className="mt-3.5 flex justify-center gap-2">{children}</div>}
    </div>
  );
}

const TYPE_KEY = {
  doc: "type.doc",
  article: "type.article",
  card: "type.card",
} as const;

/** 类型色与发布页的内容类型一致（卡片 tag-1 / 文章 tag-2 / 项目文档 tag-4） */
const TYPE_TONE = {
  card: "bg-tag-1-soft text-tag-1",
  article: "bg-tag-2-soft text-tag-2",
  doc: "bg-tag-4-soft text-tag-4",
} as const;

function TypeTag({ type, children }: { type: keyof typeof TYPE_TONE; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-[20px] items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap",
        TYPE_TONE[type]
      )}
    >
      {children}
    </span>
  );
}

function ShareRowView({
  row,
  t,
  locale,
  offline,
  onUpdate,
  onCancel,
  onUsage,
}: {
  row: PublicShareRow;
  t: PublicShareT;
  locale: string;
  offline: boolean;
  onUpdate: () => void;
  onCancel: () => void;
  onUsage: () => void;
}) {
  const state = rowState(row);
  const active = row.authorState === "active";
  const canUpdate = active && state !== "disabled" && Boolean(row.local) && !offline;
  const updateTitle = !row.local
    ? t("row.noLocalUpdate")
    : offline
      ? t("row.offlineUpdate")
      : t("action.update");
  const copy = () => void copyShareUrl(row.url, t("toast.copied"));
  const notes = [
    !row.local && active && (
      <span className="text-warn inline-flex items-center gap-1">
        <FileQuestion className="size-3" strokeWidth={1.75} aria-hidden />
        {t("row.noLocal")}
      </span>
    ),
    row.modified && <span className="text-warn">{t("mark.modified")}</span>,
    !active && <span>{t("row.linkGone")}</span>,
    active && row.sharedResourceCount > 0 && (
      <span className="truncate">
        {t("row.sharedResources", { count: row.sharedResourceCount })}
      </span>
    ),
  ].filter(Boolean);
  return (
    <div
      role="row"
      className={cn(
        "border-line-2 hover:bg-hover grid min-h-[54px] grid-cols-[minmax(0,1fr)_76px_96px_40px] items-center gap-3 border-b px-3 py-1.5 last:border-b-0 md:grid-cols-[minmax(0,1fr)_84px_108px_128px_72px_96px]",
        !active && "opacity-80"
      )}
    >
      <div role="cell" className="min-w-0">
        <b
          className={cn(
            "text-tau-body block truncate font-medium",
            active ? "text-ink-1" : "text-ink-2"
          )}
        >
          {row.title}
        </b>
        {notes.length > 0 && (
          <span className="text-ink-3 flex min-w-0 items-center gap-1.5 text-[11.5px]">
            {notes.map((note, index) => (
              <Fragment key={index}>
                {index > 0 && <span aria-hidden>·</span>}
                {note}
              </Fragment>
            ))}
          </span>
        )}
      </div>
      <span role="cell">
        <TypeTag type={row.contentType}>{t(TYPE_KEY[row.contentType])}</TypeTag>
      </span>
      <span role="cell">
        {state === "public" && <Chip tone="ok">{t("state.public")}</Chip>}
        {state === "disabled" && <Chip tone="danger">{t("state.disabled")}</Chip>}
        {state === "cancelled" && <Chip tone="mute">{t("state.cancelled")}</Chip>}
        {state === "reclaiming" && <Chip tone="mute">{t("state.reclaiming")}</Chip>}
      </span>
      <span role="cell" className="text-tau-meta text-ink-2 hidden truncate tabular-nums md:block">
        {t("row.published", {
          date: formatShareDate(row.publishedAt, locale),
          device: row.publishedHere ? t("row.thisDevice") : row.publishedByDevice.name,
        })}
      </span>
      <span role="cell" className="text-tau-meta text-ink-2 hidden tabular-nums md:block">
        {formatShareBytes(row.exclusiveBytes, locale)}
      </span>
      <span role="cell" className="flex justify-end gap-0.5">
        {active && (
          <>
            <IconButton
              className="hidden md:inline-grid"
              title={t("action.copyLink")}
              aria-label={t("action.copyLink")}
              onClick={copy}
            >
              <ShareIcon icon={Copy} />
            </IconButton>
            {state !== "disabled" && (
              <IconButton
                className="hidden md:inline-grid"
                title={updateTitle}
                aria-label={updateTitle}
                disabled={!canUpdate}
                onClick={onUpdate}
              >
                <ShareIcon icon={CloudUpload} />
              </IconButton>
            )}
            {state === "disabled" && (
              <IconButton
                className="hidden md:inline-grid"
                title={row.moderation.reason ?? t("state.disabled")}
                aria-label={t("row.disabledInfo")}
                onClick={onUsage}
              >
                <ShareIcon icon={Info} />
              </IconButton>
            )}
          </>
        )}
        <Menu
          align="end"
          trigger={
            <IconButton title={t("action.more")} aria-label={t("action.more")}>
              <ShareIcon icon={MoreHorizontal} />
            </IconButton>
          }
        >
          {active && (
            <>
              <Menu.Item
                icon={<ShareIcon icon={ExternalLink} />}
                onSelect={() => void openExternal(row.url)}
              >
                {t("action.openInBrowser")}
              </Menu.Item>
              <Menu.Item icon={<ShareIcon icon={Copy} />} onSelect={copy}>
                {t("action.copyLink")}
              </Menu.Item>
              <Menu.Item
                icon={<ShareIcon icon={CloudUpload} />}
                disabled={!canUpdate}
                onSelect={onUpdate}
              >
                {t("action.update")}
              </Menu.Item>
            </>
          )}
          <Menu.Item
            icon={<ShareIcon icon={FileText} />}
            disabled={!row.local}
            onSelect={() => openOriginal(row)}
          >
            {t("action.openOriginal")}
          </Menu.Item>
          <Menu.Item icon={<ShareIcon icon={HardDrive} />} onSelect={onUsage}>
            {t("action.viewUsage")}
          </Menu.Item>
          {active && (
            <>
              <Menu.Separator />
              <Menu.Item
                danger
                icon={<ShareIcon icon={Link2Off} />}
                disabled={offline}
                onSelect={onCancel}
              >
                {t("action.cancelShareEllipsis")}
              </Menu.Item>
            </>
          )}
        </Menu>
      </span>
    </div>
  );
}
