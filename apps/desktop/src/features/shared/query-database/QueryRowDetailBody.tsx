import {
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  BookOpen,
  ExternalLink,
  FileText,
  NotebookPen,
  RefreshCw,
  StickyNote,
  Table2,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import {
  RowDetailCloseContext,
  type RowDetailBodyHandle,
  type RowDetailBodyProps,
  type RowDetailForm,
} from "@tau/database";
import { Button, cn, toast } from "@tau/ui";
import ContentEditor from "@/components/ContentEditor";
import { readQueryDetail } from "@/commands/query-database";
import type { QueryDetail, QueryDetailDocument } from "@/commands/contracts/query-detail";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { getContentBinding } from "@/services/contentBindings";
import { getContentKit } from "@/services/editorKit";
import { createProjectCardListExtension } from "@/editor-extensions";
import { on, off } from "@/electron";
import type { DomainEventMessage } from "@/types/domain-events";
import { queryUiErrorText, useQueryUiI18n } from "./ui.i18n";
import { openQueryOriginal } from "./open";
import { QueryDetailContext } from "./detailContext";
import { usePageOptional } from "@/page/PageProvider";

const commands = { readQueryDetail };
type Original = NonNullable<QueryDetail["original"]>;
const KIND_ICON: Record<Original["kind"], LucideIcon> = {
  card: StickyNote,
  article: BookOpen,
  document: FileText,
  diary: NotebookPen,
  database: Table2,
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; detail: QueryDetail }
  | { status: "gone" }
  | { status: "error"; message: string };

const isUnavailable = (error: unknown) =>
  Boolean(error && typeof error === "object" && "code" in error) &&
  (error as { code?: unknown }).code === "QUERY_DETAIL_UNAVAILABLE";

/** 详情形态由首次打开时的 detail 目标决定；行离开结果后沿用，不因刷新改变 */
export function useQueryDetailForm(rowId: string): RowDetailForm {
  const result = useContext(QueryDetailContext);
  // 任务抽屉依赖页面浮层仲裁；不在页面内（独立窗口）时任务行只展示字段
  const inPage = usePageOptional() !== null;
  const seen = useRef(new Map<string, RowDetailForm>());
  const row = result?.rows.find(item => item.id === rowId);
  if (row && !seen.current.has(rowId))
    seen.current.set(
      rowId,
      !row.detail ? "fields" : row.detail.kind === "task" ? (inPage ? "panel" : "fields") : "body"
    );
  return seen.current.get(rowId) ?? "fields";
}

export const QueryRowDetailBody = forwardRef<RowDetailBodyHandle, RowDetailBodyProps>(
  ({ row, leadSlot, onSaveFailureChange }, ref) => {
    const result = useContext(QueryDetailContext);
    const closeDetail = useContext(RowDetailCloseContext);
    const { t } = useQueryUiI18n();
    const current = result?.rows.find(item => item.id === row.id);
    const [target] = useState(() => current?.detail ?? null);
    const databaseName = useSettingStore(state => state.setting.database.active);
    const { commands: bound, connectionId } = useDatabaseCommands(commands, databaseName);
    const [state, setState] = useState<LoadState>({ status: "loading" });
    const [retry, setRetry] = useState(0);
    const [saveFailed, setSaveFailed] = useState(false);
    // 切库后旧连接的编辑器必须卸载，不能继续往新库写
    const [boundConnection] = useState(connectionId);
    const switched = boundConnection !== connectionId;
    const detail = state.status === "ready" ? state.detail : undefined;

    const markSaveFailed = (failed: boolean) => {
      setSaveFailed(failed);
      onSaveFailureChange?.(failed);
    };

    const flush = async () => {
      const bindings = detail?.documents.map(item => getContentBinding(item.contentId)) ?? [];
      try {
        for (const binding of bindings) binding?.flushLocal?.();
        await Promise.all(bindings.map(binding => binding?.flushFragmentWrites?.()));
        markSaveFailed(false);
      } catch (error) {
        markSaveFailed(true);
        throw error;
      }
    };
    useImperativeHandle(ref, () => ({ flush }));

    useEffect(() => {
      if (!target || switched) return;
      let active = true;
      let generation = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const load = async () => {
        const request = ++generation;
        try {
          const next = await bound.readQueryDetail(target);
          if (active && request === generation) setState({ status: "ready", detail: next });
        } catch (error) {
          if (!active || request !== generation) return;
          setState(
            isUnavailable(error)
              ? { status: "gone" }
              : { status: "error", message: queryUiErrorText(error) }
          );
        }
      };
      const invalidate = () => {
        clearTimeout(timer);
        timer = setTimeout(() => void load(), 200);
      };
      const domainChanged = (_: unknown, message: DomainEventMessage) => {
        if (message.databaseName.replace(/\.db$/, "") === databaseName.replace(/\.db$/, ""))
          invalidate();
      };
      on("domain-events", domainChanged);
      on("diary:changed", invalidate);
      on("query-database:changed", invalidate);
      void load();
      return () => {
        active = false;
        clearTimeout(timer);
        off("domain-events", domainChanged);
        off("diary:changed", invalidate);
        off("query-database:changed", invalidate);
      };
    }, [target, bound, databaseName, switched, retry]);

    // 来源被删或切库：编辑器已卸载，不再有可提交的改动，解除锁定
    const editorsGone = switched || state.status === "gone";
    useEffect(() => {
      if (editorsGone && saveFailed) markSaveFailed(false);
    }); // eslint-disable-line react-hooks/exhaustive-deps

    const original = detail?.original;
    const openOriginal = () => {
      if (!original) return;
      void (async () => {
        if (closeDetail && !(await closeDetail())) return;
        await openQueryOriginal(original);
      })().catch(error => toast.error(queryUiErrorText(error)));
    };
    const retrySave = () =>
      void flush()
        .then(() => toast.success(t("detail.saved")))
        .catch(() => toast.error(t("detail.saveStillFailed")));

    const lead = leadSlot && (
      <SourceLead
        original={original}
        disabled={saveFailed || editorsGone}
        lockedReason={saveFailed ? t("detail.saveLocked") : undefined}
        onOpen={openOriginal}
      />
    );
    const portal = lead && leadSlot ? createPortal(lead, leadSlot) : null;

    if (!target) return portal;
    if (switched || state.status === "gone")
      return (
        <>
          {portal}
          <DetailState
            icon={Trash2}
            title={t("detail.gone")}
            description={switched ? t("detail.switched") : t("detail.goneHint")}
          />
        </>
      );
    if (state.status === "error")
      return (
        <>
          {portal}
          <DetailState
            icon={AlertCircle}
            title={t("detail.readFailed")}
            description={state.message}
            action={
              <Button size="sm" variant="secondary" onClick={() => setRetry(value => value + 1)}>
                <RefreshCw className="size-3.5" strokeWidth={1.75} />
                {t("detail.retry")}
              </Button>
            }
          />
        </>
      );
    if (!detail)
      return (
        <>
          {portal}
          <DetailSkeleton />
        </>
      );
    const segmented = detail.documents.some(item => item.owner?.kind === "diary-moment");
    return (
      <div className="flex flex-col">
        {portal}
        {saveFailed && <SaveFailedBar onRetry={retrySave} />}
        {detail.segment && (
          <p className="text-ink-3 text-tau-meta mb-2 flex items-center gap-1.5">
            {t("detail.segmentOf", {
              index: detail.segment.index + 1,
              total: detail.segment.total,
            })}
            <span aria-hidden>·</span>
            <button
              type="button"
              disabled={saveFailed}
              onClick={openOriginal}
              className="text-accent-text inline-flex items-center gap-1 hover:underline hover:underline-offset-[3px] disabled:opacity-40"
            >
              {t("detail.viewWhole")}
              <ExternalLink className="size-3" strokeWidth={2} />
            </button>
          </p>
        )}
        {detail.documents.map(item => (
          <SourceDocument
            key={`${connectionId}:${item.contentId}:${item.createdAt}:${item.owner?.kind ?? "content"}:${item.owner?.id ?? ""}`}
            document={item}
            segmented={segmented}
            placeholder={segmented ? t("detail.segmentPlaceholder") : t("detail.placeholder")}
          />
        ))}
        {!detail.documents.length && (
          <p className="text-ink-3 text-tau-body">{t("detail.empty")}</p>
        )}
      </div>
    );
  }
);

/** 头部左侧：类型 · 来源标题 ↗，是详情里唯一的打开原文入口 */
function SourceLead({
  original,
  disabled,
  lockedReason,
  onOpen,
}: {
  original?: Original;
  disabled: boolean;
  lockedReason?: string;
  onOpen(): void;
}) {
  const { t } = useQueryUiI18n();
  if (!original) return null;
  const Icon = KIND_ICON[original.kind];
  const kind = t(`detail.kind.${original.kind}`);
  const title = original.title || (original.kind === "diary" ? original.date : undefined);
  return (
    <button
      type="button"
      disabled={disabled}
      title={lockedReason}
      aria-label={t("detail.openOriginal", { title: title ?? kind })}
      onClick={onOpen}
      className={cn(
        "text-ink-2 text-tau-meta -ml-2 flex h-7 min-w-0 items-center gap-1.5 rounded-[7px] px-2",
        "hover:bg-hover hover:text-ink-1 disabled:pointer-events-auto disabled:opacity-40 disabled:hover:bg-transparent"
      )}
    >
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
      <span className="shrink-0">{kind}</span>
      {title && (
        <>
          <span className="text-ink-3 shrink-0">·</span>
          <span className="min-w-0 truncate">{title}</span>
        </>
      )}
      <ExternalLink className="text-ink-3 size-3 shrink-0" strokeWidth={2} />
    </button>
  );
}

function DetailState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div role="status" className="mt-4 flex max-w-[520px] flex-col items-start gap-2">
      <p className="text-ink-1 flex items-center gap-2 text-[15px] font-semibold">
        <Icon className="size-4" strokeWidth={1.75} />
        {title}
      </p>
      <p className="text-ink-2 text-tau-body">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

function DetailSkeleton() {
  const { t } = useQueryUiI18n();
  return (
    <div role="status" aria-label={t("detail.loading")} className="flex flex-col gap-3.5 pt-1">
      {[96, 90, 72, 86].map(width => (
        <div
          key={width}
          className="bg-sunken h-3.5 animate-pulse rounded-[6px] opacity-60"
          style={{ width: `${width}%` }}
        />
      ))}
    </div>
  );
}

function SaveFailedBar({ onRetry }: { onRetry(): void }) {
  const { t } = useQueryUiI18n();
  return (
    <div
      role="alert"
      className="bg-danger-soft text-danger text-tau-meta mb-4 flex items-center gap-2.5 rounded-[9px] px-3 py-2"
    >
      <AlertCircle className="size-3.5 shrink-0" strokeWidth={1.75} />
      <div className="min-w-0 flex-1">
        {t("detail.saveFailed")}
        <span className="text-ink-2 block text-[12px]">{t("detail.saveFailedHint")}</span>
      </div>
      <Button size="sm" variant="primary" onClick={onRetry}>
        {t("detail.retrySave")}
      </Button>
    </div>
  );
}

function SourceDocument({
  document: item,
  segmented,
  placeholder,
}: {
  document: QueryDetailDocument;
  segmented: boolean;
  placeholder: string;
}) {
  const { locale } = useQueryUiI18n();
  const owner = item.owner;
  const ownerKind = owner?.kind;
  const ownerId = owner?.id;
  const source = useMemo(
    () => ({
      sourceType: ownerKind && ownerKind !== "diary-moment" ? ownerKind : ("content" as const),
      sourceId:
        ownerKind && ownerKind !== "diary-moment" && ownerId !== undefined
          ? ownerId
          : item.contentId,
    }),
    [ownerKind, ownerId, item.contentId]
  );
  const extensions = useMemo(
    () =>
      ownerKind === "project-item" && ownerId !== undefined
        ? [createProjectCardListExtension(ownerId)]
        : [],
    [ownerKind, ownerId]
  );
  const editor = (
    <ContentEditor
      contentId={item.contentId}
      source={source}
      editingContext={owner ? { entityType: owner.kind, entityId: owner.id } : undefined}
      kit={getContentKit()}
      extensions={extensions}
      readonly={false}
      placeHolder={placeholder}
      className="min-h-[120px] [overflow-wrap:anywhere] break-words"
    />
  );
  if (!segmented) return editor;
  const time =
    item.writtenAt === undefined
      ? undefined
      : new Intl.DateTimeFormat(locale, {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(item.writtenAt);
  return (
    // 每段独立会话；聚焦段左缘一条细线标出正在写哪一段
    <section
      aria-label={time}
      className={cn(
        "relative mt-6 first:mt-0",
        "before:absolute before:inset-y-0.5 before:-left-[18px] before:w-0.5 before:rounded-full before:bg-transparent before:transition-colors",
        "focus-within:before:bg-accent"
      )}
    >
      {time && (
        <div className="text-ink-3 after:bg-line-2 mb-1.5 flex items-center gap-2 text-[12px] tabular-nums after:h-px after:flex-1">
          {time}
        </div>
      )}
      {editor}
    </section>
  );
}
