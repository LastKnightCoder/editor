import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import {
  Check,
  Folder,
  FolderOpen,
  Info,
  Link,
  Lock,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Button, ConfirmDialog, ProgressBar, ROW_DIVIDER, toast } from "@tau/ui";
import { selectDirectoryWithDialog } from "@/commands/extra";
import {
  changeModelStorage,
  dismissRetainedModelStorage,
  inspectModelStorage,
  onModelStorageChanged,
  onModelStorageProgress,
  openModelStorage,
  openRetainedModelStorage,
  readModelStorage,
  resetModelStorage,
} from "@/commands/model-storage";
import type {
  ModelStorageApplied,
  ModelStorageErrorCode,
  ModelStorageInspection,
  ModelStorageKind,
  ModelStorageProgress,
  ModelStorageResult,
  ModelStorageSnapshot,
} from "@/commands/contracts/model-storage";
import { modelStorageText as t, useModelStorageI18n } from "./model-storage.i18n";
import {
  defaultMode,
  errorText,
  formatBytes,
  nounOf,
  overallPercent,
  phaseText,
  type ModelStorageMode,
  type StorageFailure,
} from "./model-storage-flow";
import { ModelStorageDialog, PathText, type ModelStorageStage } from "./ModelStorageDialog";
import useSettingStore from "@/stores/useSettingStore";
import { queryClient } from "@/queryClient";
import type { LibraryCatalogSnapshot } from "@/commands/contracts/library-storage";
import { LIBRARY_CATALOG_QUERY } from "@/features/library-storage/catalog";
import { joinDirectory, libraryDisplayName } from "@/features/library-storage/move-state";

class StorageCommandError extends Error {
  constructor(
    public readonly code: ModelStorageErrorCode,
    detail: string
  ) {
    super(detail);
  }
}
function unwrap<T>(result: ModelStorageResult<T>): T {
  if (!result.success) throw new StorageCommandError(result.code, result.error);
  return result.data;
}
const storageFailure = (error: unknown): StorageFailure =>
  error instanceof StorageCommandError
    ? { code: error.code, detail: error.message }
    : { code: "io", detail: error instanceof Error ? error.message : String(error) };

interface Flow {
  inspection: ModelStorageInspection;
  mode: ModelStorageMode;
  stage: ModelStorageStage;
  applied: ModelStorageApplied | null;
  failure: StorageFailure | null;
  failedPhase: ModelStorageProgress["phase"] | null;
}

export function ModelDirectoryRow({
  kind,
  currentModel,
  onRefresh,
  refreshing = false,
  disabled = false,
}: {
  kind: ModelStorageKind;
  currentModel?: string;
  onRefresh: () => void;
  refreshing?: boolean;
  disabled?: boolean;
}) {
  useModelStorageI18n();
  const databaseName = useSettingStore(state => state.setting.database.active);
  const [snapshot, setSnapshot] = useState<ModelStorageSnapshot | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [followOpen, setFollowOpen] = useState(false);
  // 数据库清单在进入应用前已读取并缓存，这里只取当前库的根目录。
  const library = queryClient
    .getQueryData<LibraryCatalogSnapshot>(LIBRARY_CATALOG_QUERY)
    ?.libraries.find(item => item.name === databaseName);
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<ModelStorageProgress | null>(null);
  const mounted = useRef(false);
  const version = useRef(0);
  const dialogOpenRef = useRef(false);
  dialogOpenRef.current = dialogOpen;
  const lastPhase = useRef<ModelStorageProgress["phase"] | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const next = unwrap(await readModelStorage(kind));
      if (!mounted.current || request !== version.current) return;
      setSnapshot(next);
      setProgress(next.operation);
    } catch (error) {
      if (mounted.current && request === version.current)
        toast.error(errorText(storageFailure(error)));
    }
  }, [kind]);

  useEffect(() => {
    mounted.current = true;
    const changed = onModelStorageChanged(value => {
      if (value.kind !== kind || (value.databaseName && value.databaseName !== databaseName))
        return;
      void refresh();
      onRefreshRef.current();
    });
    const report = onModelStorageProgress(value => {
      if (value.kind !== kind || (value.databaseName && value.databaseName !== databaseName))
        return;
      lastPhase.current = value.phase;
      setProgress(value);
    });
    void refresh();
    return () => {
      mounted.current = false;
      changed();
      report();
    };
  }, [kind, refresh, databaseName]);

  const inspect = async (target: string, keep?: Flow) => {
    const inspection = unwrap(await inspectModelStorage(kind, target));
    return {
      inspection,
      mode: keep?.mode ?? defaultMode(inspection, currentModel),
      stage: "confirm",
      applied: null,
      failure: null,
      failedPhase: null,
    } satisfies Flow;
  };

  const choose = async (target?: string) => {
    setPending(true);
    try {
      const directory = target ?? (await selectDirectoryWithDialog());
      if (!directory || !mounted.current) return;
      const next = await inspect(directory);
      if (!mounted.current) return;
      setFlow(next);
      setDialogOpen(true);
    } catch (error) {
      toast.error(errorText(storageFailure(error)));
    } finally {
      if (mounted.current) setPending(false);
    }
  };

  const reopen = () => {
    if (mounted.current) setDialogOpen(true);
  };

  const start = async (current: Flow) => {
    const noun = nounOf(kind);
    lastPhase.current = "checking";
    setFlow({ ...current, stage: "run" });
    setProgress({
      id: "",
      kind,
      phase: "checking",
      copiedBytes: 0,
      totalBytes: current.inspection.copyBytes,
    });
    try {
      const applied = unwrap(
        await changeModelStorage({
          id: crypto.randomUUID(),
          kind,
          directory: current.inspection.directory,
          target: current.inspection.target,
          mode: current.mode,
        })
      );
      if (!dialogOpenRef.current || !mounted.current) {
        const action = mounted.current ? { label: t("action.view"), onClick: reopen } : undefined;
        if (applied.retainedDirectories.length)
          toast.warning(t("message.retained", { count: applied.retainedDirectories.length }), {
            action,
          });
        else toast.success(t("message.applied", { noun }), { action });
      }
      if (mounted.current) setFlow({ ...current, stage: "done", applied });
    } catch (error) {
      const failure = storageFailure(error);
      if (!dialogOpenRef.current || !mounted.current)
        toast.error(t("message.failed", { noun }), {
          action: mounted.current ? { label: t("action.view"), onClick: reopen } : undefined,
        });
      if (mounted.current)
        setFlow({ ...current, stage: "fail", failure, failedPhase: lastPhase.current });
    } finally {
      if (mounted.current) {
        setProgress(null);
        onRefreshRef.current();
        await refresh();
      }
    }
  };

  const retry = async () => {
    if (!flow) return;
    setPending(true);
    try {
      const next = await inspect(flow.inspection.target, flow);
      if (!mounted.current) return;
      if (next.inspection.parentSuggestion) setFlow(next);
      else void start(next);
    } catch (error) {
      if (mounted.current) setFlow({ ...flow, failure: storageFailure(error) });
    } finally {
      if (mounted.current) setPending(false);
    }
  };

  const run = async (operation: () => Promise<ModelStorageResult<null>>) => {
    try {
      unwrap(await operation());
    } catch (error) {
      toast.error(errorText(storageFailure(error)));
    }
  };

  const close = () => {
    setDialogOpen(false);
    if (flow?.stage !== "run") setFlow(null);
  };

  const running = flow?.stage === "run" || Boolean(progress);
  const locked = !running && (disabled || Boolean(snapshot?.busy));
  const blocked = locked || running || pending;
  const percent = overallPercent(progress);
  const retained = snapshot?.retainedDirectories ?? [];
  const noun = nounOf(kind);
  const follows = snapshot?.followsLibrary === true;
  const libraryName = libraryDisplayName(databaseName);
  const followDirectory =
    library?.layout === "directory"
      ? joinDirectory(library.root, kind === "embedding" ? "embedding-models" : "models")
      : undefined;
  const restoreFollowing = async () => {
    unwrap(await resetModelStorage(kind, "use", crypto.randomUUID()));
    await refresh();
    onRefreshRef.current();
  };

  return (
    <>
      <div className={clsx("@container px-3 pt-3.5 pb-3", ROW_DIVIDER)}>
        <div className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-x-3 gap-y-1 @[560px]:grid-cols-[32px_minmax(0,1fr)_auto]">
          <span className="rounded-tau-sm bg-hover text-ink-2 grid size-8 place-items-center">
            <Folder size={15} strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <div className="text-tau-body-lg text-ink-1 flex items-center gap-2 font-medium">
              {t("ui.location")}
              {snapshot?.followsLibrary !== undefined && (
                <span
                  className={clsx(
                    "text-tau-micro rounded-full px-2 font-normal",
                    follows ? "bg-accent-soft text-accent-text" : "bg-hover text-ink-2"
                  )}
                >
                  {follows ? t("ui.followsLibrary", { name: libraryName }) : t("ui.custom")}
                </span>
              )}
              <span className="bg-hover text-ink-2 text-tau-micro rounded-full px-2 font-normal">
                {t("ui.localOnly")}
              </span>
            </div>
            <div className="mt-0.5 leading-[1.55]" title={snapshot?.directory}>
              {snapshot ? <PathText path={snapshot.directory} /> : "—"}
            </div>
          </div>
          <div className="col-start-2 row-start-3 mt-1.5 flex items-center gap-1.5 @[560px]:col-start-3 @[560px]:row-start-1 @[560px]:mt-0">
            <Button
              variant="ghost"
              icon={FolderOpen}
              title={t("ui.openHint")}
              disabled={running}
              onClick={() => void run(() => openModelStorage(kind))}
            >
              {t("ui.open")}
            </Button>
            <Button
              disabled={blocked}
              loading={pending && !flow}
              aria-describedby={locked ? `model-storage-lock-${kind}` : undefined}
              onClick={() => void choose()}
            >
              {follows ? t("ui.useCustom") : t("ui.change")}
            </Button>
          </div>
          <div className="text-tau-sm text-ink-2 col-start-2 flex flex-wrap gap-x-3.5 gap-y-0.5 @[560px]:col-span-2">
            <span>
              {snapshot?.models.length
                ? t("ui.models", {
                    count: snapshot.models.length,
                    size: snapshot.totalBytes === null ? "—" : formatBytes(snapshot.totalBytes),
                  })
                : t("ui.noModels")}
            </span>
            {snapshot?.freeBytes != null && (
              <span>{t("ui.free", { size: formatBytes(snapshot.freeBytes) })}</span>
            )}
          </div>
          <p className="text-tau-sm text-ink-2 col-start-2 @[560px]:col-span-2">
            {snapshot?.followsLibrary === undefined
              ? t(`kind.${kind}.scope`)
              : follows
                ? t("ui.followScope")
                : t("ui.customScope", { noun })}
          </p>
          {snapshot && !snapshot.available && <Line tone="warn">{t("ui.unavailable")}</Line>}
          {locked && (
            <Line tone="lock" id={`model-storage-lock-${kind}`}>
              {t("ui.locked", { noun })}
            </Line>
          )}
          {retained.length > 0 && (
            <Line tone="warn">
              {t("ui.retained", { count: retained.length })}{" "}
              <button
                type="button"
                className="text-accent-text whitespace-nowrap hover:underline"
                onClick={() => void run(() => openRetainedModelStorage(kind))}
              >
                {t("ui.openRetained")}
              </button>
              {" · "}
              <button
                type="button"
                className="text-accent-text whitespace-nowrap hover:underline"
                onClick={() =>
                  void run(() => dismissRetainedModelStorage(kind)).then(() => refresh())
                }
              >
                {t("ui.dismissRetained")}
              </button>
            </Line>
          )}
          {progress && (
            <div role="status" className="col-start-2 mt-2 @[560px]:col-span-2">
              <div className="text-tau-sm mb-1.5 flex justify-between gap-2.5">
                <span className="text-ink-1 min-w-0 truncate">{phaseText(progress)}</span>
                <span className="text-ink-2 tabular-nums">{Math.floor(percent)}%</span>
              </div>
              <ProgressBar value={percent} label={phaseText(progress)} />
              {flow?.stage === "run" && (
                <div className="text-tau-sm text-ink-2 mt-2 flex items-center justify-between gap-2.5">
                  <span className="min-w-0 truncate">
                    {t("ui.taskTarget", { path: flow.inspection.target })}
                  </span>
                  <Button size="sm" variant="ghost" onClick={reopen}>
                    {t("ui.details")}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {snapshot?.followsLibrary === false && (
        <div className={clsx("flex min-h-12 items-center gap-4 px-3 py-2.5", ROW_DIVIDER)}>
          <div className="min-w-0 flex-1">
            <div className="text-tau-body text-ink-1">{t("follow.row")}</div>
            <p className="text-tau-meta text-ink-2 break-all">
              {t("follow.rowHint", { path: snapshot.directory })}
            </p>
          </div>
          <Button size="sm" icon={Link} disabled={blocked} onClick={() => setFollowOpen(true)}>
            {t("ui.followLibrary")}
          </Button>
        </div>
      )}
      <div className={clsx("flex min-h-10 items-center gap-4 px-3 py-2", ROW_DIVIDER)}>
        <span className="text-tau-meta text-ink-2 min-w-0 flex-1">{t("ui.listHeader")}</span>
        <Button
          size="sm"
          variant="ghost"
          icon={RefreshCw}
          aria-label={t("ui.rescanLabel")}
          disabled={running || refreshing}
          onClick={() => {
            void refresh();
            onRefreshRef.current();
          }}
        >
          {t("ui.rescan")}
        </Button>
      </div>
      <ConfirmDialog
        open={followOpen}
        onOpenChange={setFollowOpen}
        title={t("follow.title", { noun })}
        description={
          <div className="grid gap-3">
            <div className="rounded-tau-md bg-surface shadow-card px-3.5 py-1">
              <div className="grid grid-cols-[34px_minmax(0,1fr)] items-baseline gap-2.5 py-2">
                <span className="text-tau-meta text-ink-3">{t("follow.now")}</span>
                <PathText path={snapshot?.directory ?? ""} />
              </div>
              {followDirectory && (
                <div className="border-line-1 grid grid-cols-[34px_minmax(0,1fr)] items-baseline gap-2.5 border-t py-2">
                  <span className="text-tau-meta text-accent-text">{t("follow.to")}</span>
                  <div>
                    <PathText path={followDirectory} />
                    <p className="text-tau-meta text-ink-2 mt-px">
                      {t("follow.toHint", { name: libraryName })}
                    </p>
                  </div>
                </div>
              )}
            </div>
            <ul className="text-tau-sm text-ink-2 grid gap-1">
              <li className="flex gap-2">
                <Check size={13} strokeWidth={2} className="text-ok mt-[3px] flex-none" />
                {t("follow.kept")}
              </li>
              <li className="text-ink-3 flex gap-2">
                <Info size={13} strokeWidth={1.75} className="mt-[3px] flex-none" />
                {t("follow.redownload")}
              </li>
            </ul>
          </div>
        }
        impact={t("confirm.subtitle")}
        confirmText={t("follow.confirm")}
        onConfirm={() =>
          restoreFollowing().catch(error => {
            toast.error(errorText(storageFailure(error)));
            throw error;
          })
        }
      />
      {flow && (
        <ModelStorageDialog
          open={dialogOpen}
          kind={kind}
          snapshot={snapshot}
          inspection={flow.inspection}
          mode={flow.mode}
          stage={flow.stage}
          progress={progress}
          applied={flow.applied}
          failure={flow.failure}
          failedPhase={flow.failedPhase}
          currentModel={currentModel}
          pending={pending}
          onModeChange={mode => setFlow({ ...flow, mode })}
          onStart={() => void start(flow)}
          onRepick={() => void choose()}
          onUseParent={() =>
            flow.inspection.parentSuggestion && void choose(flow.inspection.parentSuggestion)
          }
          onRetry={() => void retry()}
          onOpenNew={() => void run(() => openModelStorage(kind))}
          onOpenRetained={() => void run(() => openRetainedModelStorage(kind))}
          onClose={close}
        />
      )}
    </>
  );
}

function Line({ tone, id, children }: { tone: "warn" | "lock"; id?: string; children: ReactNode }) {
  const Icon = tone === "warn" ? TriangleAlert : Lock;
  return (
    <div
      id={id}
      className="text-tau-sm text-ink-2 col-start-2 mt-1.5 flex items-start gap-2 @[560px]:col-span-2"
    >
      <Icon
        size={13}
        strokeWidth={1.75}
        className={clsx("mt-[3px] flex-none", tone === "warn" ? "text-warn" : "text-ink-3")}
      />
      <span>{children}</span>
    </div>
  );
}
