import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useI18n, type PluginContext } from "@tau/plugins";
import type { BackendState } from "@tau/plugins/backend";
import { agentJson } from "@tau/plugins/agent-protocol";
import {
  Button,
  ConfirmDialog,
  IconButton,
  Input,
  Menu,
  Spinner,
  Switch,
  Tag,
  toast,
} from "@tau/ui";
import {
  Ban,
  Blocks,
  CircleAlert,
  CirclePause,
  CircleX,
  Clock,
  Copy,
  Download,
  Folder,
  FolderOpen,
  GitBranch,
  Info,
  Link,
  MoreHorizontal,
  Package,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { messages } from "./i18n";
import type { PiPackageManager } from "./manager";
import type { InstallJobs, JobView, JobsSnapshot } from "./jobs";
import {
  resourceKinds,
  sourceOf,
  type PackageSelection,
  type PackageSummary,
  type PiPackageSpec,
} from "./model";

const ICON = { size: 15, strokeWidth: 1.75 } as const;
type MessageKey = Parameters<typeof messages.ref>[0];
type T = (key: MessageKey, values?: Record<string, string | number | boolean>) => string;

export interface PackagesRuntime {
  context: PluginContext;
  manager: PiPackageManager;
  jobs: InstallJobs;
}

function sourceKind(source: string): "git" | "local" | "npm" {
  if (/^git:|^git\+|\.git(#|@|$)|^(https?|ssh):\/\//i.test(source)) return "git";
  if (/^npm:/i.test(source)) return "npm";
  if (/^([a-z]:[\\/]|[\\/]|\.{1,2}[\\/]|~[\\/])/i.test(source)) return "local";
  return "npm";
}
const SOURCE_ICON = { git: GitBranch, local: Folder, npm: Package } as const;

export function resourceText(t: T, counts: PackageSummary["counts"]): string {
  return resourceKinds
    .filter(kind => counts[kind] > 0)
    .map(kind => t(`kind.${kind}`, { count: counts[kind] }))
    .join(" · ");
}

function elapsedText(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function useBackendState(context: PluginContext): BackendState | undefined {
  const [state, setState] = useState<BackendState>();
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = () =>
      void context.backend
        .getState()
        .then(status => {
          if (!active) return;
          setState(status.state);
          // 授权在插件详情页完成，回到本页时据此撤掉提示。
          if (status.state === "blocked") timer = setTimeout(read, 2000);
        })
        .catch(() => undefined);
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [context]);
  return state;
}

function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

export function Packages({
  runtime,
  focusSource,
}: {
  runtime: PackagesRuntime;
  focusSource?: boolean;
}) {
  const { context, manager, jobs } = runtime;
  const { t } = useI18n(messages);
  const [selections, setSelections] = useState<PackageSelection[]>();
  const [snapshot, setSnapshot] = useState<JobsSnapshot>(jobs.current());
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [removing, setRemoving] = useState<PackageSelection>();
  const backend = useBackendState(context);
  const blocked = backend === "blocked";

  const refresh = async () => setSelections(await manager.selections());
  useEffect(() => {
    let active = true;
    void manager
      .selections()
      .then(value => active && setSelections(value))
      .catch(error => active && setError(String(error)));
    const stop = jobs.watch(next => {
      setSnapshot(next);
      // 任务完成即被应用，列表随之刷新。
      void manager.selections().then(
        value => active && setSelections(value),
        () => undefined
      );
    });
    return () => {
      active = false;
      stop();
    };
  }, [manager, jobs]);

  const active = snapshot.views.some(view => view.state === "running" || view.state === "queued");
  const now = useNow(active);
  const updating = useMemo(
    () => new Set(snapshot.views.flatMap(view => (view.job.replace ? [view.job.replace] : []))),
    [snapshot]
  );

  const install = async (spec: PiPackageSpec, replace?: string) => {
    setError("");
    const request = {
      operationId: crypto.randomUUID(),
      spec,
      ...(replace ? { replace } : {}),
    };
    try {
      await manager.start(agentJson(request));
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      void jobs.sync();
    }
  };
  const pickFolder = async () => {
    try {
      const [path] = await context.app.pickLocalPaths({
        type: "directory",
        title: t("pickFolder"),
      });
      if (!path) return;
      setSource(path);
      setError("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const submit = async () => {
    const value = source.trim();
    if (!value || submitting) return;
    setSubmitting(true);
    if (await install(value)) setSource("");
    setSubmitting(false);
  };
  const edit = async (input: { installationId: string; enabled?: boolean; remove?: boolean }) => {
    try {
      await manager.edit(agentJson(input));
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
  const toggle = (item: PackageSelection, enabled: boolean) =>
    void edit({ installationId: item.package.installationId, enabled }).then(
      () =>
        toast.success(
          t(enabled ? "toast.enabled" : "toast.disabled", {
            name: item.package.summary.name,
          })
        ),
      () => undefined
    );
  const remove = async (item: PackageSelection) => {
    await edit({ installationId: item.package.installationId, remove: true });
    toast.success(t("toast.removed", { name: item.package.summary.name }), {
      duration: 6000,
      // 移除只改资料库里的选择，本地副本仍在，原样放回即可撤销。
      action: {
        label: t("action.undo"),
        onClick: () => void manager.restore(item).then(refresh),
      },
    });
  };

  return (
    <div className="pi-page">
      <div className="pi-card">
        <section className="pi-packages" aria-label={t("title")}>
          <header className="pi-head">
            <h1>{t("title")}</h1>
            <p>{t("description")}</p>
          </header>
          {blocked && (
            <div className="pi-banner" role="status">
              <ShieldAlert {...ICON} />
              <div>
                <b>{t("blocked.title")}</b>
                <p>{t("blocked.body")}</p>
              </div>
            </div>
          )}
          <form
            className="pi-add"
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <label htmlFor="pi-package-source" className="pi-sr">
              {t("source")}
            </label>
            <div className="pi-add-row">
              <Input
                id="pi-package-source"
                lead={Link}
                value={source}
                autoFocus={focusSource}
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                onChange={event => {
                  setSource(event.target.value);
                  if (error) setError("");
                }}
                placeholder={t("sourcePlaceholder")}
                wrapperClassName="pi-grow"
                className="pi-mono"
              />
              <IconButton
                aria-label={t("pickFolder")}
                title={t("pickFolder")}
                disabled={blocked || submitting}
                onClick={() => void pickFolder()}
              >
                <FolderOpen {...ICON} />
              </IconButton>
              <Button
                type="submit"
                variant="primary"
                disabled={blocked || submitting || !source.trim()}
              >
                <Download {...ICON} />
                {t("install")}
              </Button>
            </div>
            {error ? (
              <p className="pi-add-error" role="alert">
                <CircleAlert size={13} strokeWidth={1.75} />
                {error}
              </p>
            ) : (
              <div className="pi-add-hint">
                {[
                  "npm:pi-web-access",
                  "git:github.com/user/repo@v1.0.0",
                  "D:\\pi\\my-extension",
                ].map(example => (
                  <button key={example} type="button" onClick={() => setSource(example)}>
                    {example}
                  </button>
                ))}
              </div>
            )}
          </form>
          {snapshot.views.length > 0 && (
            <Section title={t("section.jobs")}>
              {snapshot.views.map(view => (
                <JobRow
                  key={view.job.operationId}
                  view={view}
                  now={now}
                  t={t}
                  blocked={blocked}
                  onCancel={() =>
                    void jobs
                      .cancel(view.job.operationId)
                      .catch(error => toast.error(String(error)))
                  }
                  onRetry={() =>
                    void manager
                      .dismiss(view.job.operationId)
                      .then(() => install(view.job.spec, view.job.replace))
                  }
                  onDismiss={() =>
                    void manager.dismiss(view.job.operationId).then(() => jobs.sync())
                  }
                />
              ))}
            </Section>
          )}
          {selections && selections.length > 0 ? (
            <Section title={t("section.installed")} count={selections.length}>
              {selections.map(item => (
                <PackageRow
                  key={item.package.installationId}
                  item={item}
                  t={t}
                  updating={updating.has(item.package.installationId)}
                  blocked={blocked}
                  onToggle={enabled => toggle(item, enabled)}
                  onUpdate={() => void install(item.spec, item.package.installationId)}
                  onRemove={() => setRemoving(item)}
                />
              ))}
            </Section>
          ) : selections && snapshot.ready && !snapshot.views.length ? (
            <div className="pi-empty">
              <span className="pi-empty-icon">
                <Blocks size={20} strokeWidth={1.75} />
              </span>
              <h3>{t("emptyTitle")}</h3>
              <p>{t("emptyBody")}</p>
            </div>
          ) : null}
          <p className="pi-foot">
            <Info size={13} strokeWidth={1.75} />
            {t("footer")}
          </p>
          <ConfirmDialog
            open={!!removing}
            onOpenChange={open => !open && setRemoving(undefined)}
            title={t("remove.title", {
              name: removing?.package.summary.name ?? "",
            })}
            description={t("remove.description")}
            impact={
              removing && resourceText(t, removing.package.summary.counts)
                ? t("remove.impact", {
                    resources: resourceText(t, removing.package.summary.counts),
                  })
                : undefined
            }
            confirmText={t("remove.confirm")}
            danger
            onConfirm={async () => {
              if (removing) await remove(removing);
              setRemoving(undefined);
            }}
          />
        </section>
      </div>
    </div>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <div className="pi-section">
      <h2>
        {title}
        {count !== undefined && <span className="pi-count">{count}</span>}
      </h2>
      <div className="pi-list">{children}</div>
    </div>
  );
}

function PackageRow({
  item,
  t,
  updating,
  blocked,
  onToggle,
  onUpdate,
  onRemove,
}: {
  item: PackageSelection;
  t: T;
  updating: boolean;
  blocked: boolean;
  onToggle(enabled: boolean): void;
  onUpdate(): void;
  onRemove(): void;
}) {
  const summary = item.package.summary;
  const SourceIcon = SOURCE_ICON[sourceKind(sourceOf(item.spec))];
  const resources = resourceText(t, summary.counts);
  return (
    <div className="pi-package" data-enabled={item.enabled || undefined}>
      <span className="pi-avatar">
        <SourceIcon {...ICON} />
      </span>
      <div className="pi-package-main">
        <div className="pi-package-title">
          <strong title={summary.name}>{summary.name}</strong>
          {summary.version && <span className="pi-version">{summary.version}</span>}
          {!item.enabled && <Tag color="gray">{t("disabled")}</Tag>}
          {updating && <Tag color="blue">{t("job.update")}</Tag>}
        </div>
        <div className="pi-package-meta">
          {resources && <span>{resources}</span>}
          <span className="pi-source" title={summary.source}>
            {summary.source}
          </span>
        </div>
      </div>
      <div className="pi-package-actions">
        <Switch checked={item.enabled} aria-label={t("enabled")} onCheckedChange={onToggle} />
        <Menu
          align="end"
          trigger={
            <IconButton aria-label={t("action.more")} title={t("action.more")}>
              <MoreHorizontal {...ICON} />
            </IconButton>
          }
        >
          <Menu.Item
            icon={<RefreshCw {...ICON} />}
            disabled={updating || blocked}
            onSelect={onUpdate}
          >
            {t("action.update")}
          </Menu.Item>
          <Menu.Item
            icon={<Copy {...ICON} />}
            onSelect={() =>
              void navigator.clipboard
                .writeText(summary.source)
                .then(() => toast.success(t("toast.copied")))
            }
          >
            {t("action.copySource")}
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item danger icon={<Trash2 {...ICON} />} onSelect={onRemove}>
            {t("action.remove")}
          </Menu.Item>
        </Menu>
      </div>
    </div>
  );
}

function JobRow({
  view,
  now,
  t,
  blocked,
  onCancel,
  onRetry,
  onDismiss,
}: {
  view: JobView;
  now: number;
  t: T;
  blocked: boolean;
  onCancel(): void;
  onRetry(): void;
  onDismiss(): void;
}) {
  const [details, setDetails] = useState(false);
  const source = sourceOf(view.job.spec);
  const { state } = view;
  const live = state === "running" || state === "queued" || state === "canceling";
  const icon =
    state === "running" || state === "canceling" ? (
      <Spinner className="size-3.5 border-[1.5px]" />
    ) : state === "queued" || state === "waiting" ? (
      <Clock {...ICON} />
    ) : state === "failed" ? (
      <CircleX {...ICON} />
    ) : state === "canceled" ? (
      <Ban {...ICON} />
    ) : (
      <CirclePause {...ICON} />
    );
  const hint =
    state === "running"
      ? view.startedAt
        ? t("job.runningHint", { elapsed: elapsedText(view.startedAt, now) })
        : t("job.runningHintNoTime")
      : state === "failed"
        ? t(`error.${view.code ?? "failed"}`)
        : t(`job.${state}Hint`);
  const tone =
    state === "failed"
      ? "red"
      : state === "interrupted" || state === "canceling"
        ? "yellow"
        : "gray";
  return (
    <div className="pi-job" data-state={state}>
      <span className="pi-avatar">{icon}</span>
      <div className="pi-package-main">
        <div className="pi-package-title">
          <strong className="pi-mono" title={source}>
            {source}
          </strong>
          <Tag color={tone}>{t(`job.${state}`)}</Tag>
        </div>
        <div className="pi-package-meta" role={state === "failed" ? "alert" : undefined}>
          {hint}
        </div>
        {live && state !== "canceling" && <div className="pi-progress" aria-hidden />}
        {details && view.error && <pre className="pi-log">{view.error}</pre>}
      </div>
      <div className="pi-package-actions">
        {live ? (
          <Button variant="ghost" size="sm" disabled={state === "canceling"} onClick={onCancel}>
            {state === "canceling" ? t("action.canceling") : t("action.cancel")}
          </Button>
        ) : state === "waiting" ? null : (
          <>
            {state === "failed" && view.error && (
              <Button variant="ghost" size="sm" onClick={() => setDetails(value => !value)}>
                {details ? t("action.hideDetails") : t("action.details")}
              </Button>
            )}
            <Button size="sm" disabled={blocked} onClick={onRetry}>
              {state === "failed" || state === "interrupted"
                ? t("action.retry")
                : t("action.reinstall")}
            </Button>
            <IconButton
              aria-label={t("action.dismiss")}
              title={t("action.dismiss")}
              onClick={onDismiss}
            >
              <X {...ICON} />
            </IconButton>
          </>
        )}
      </div>
    </div>
  );
}
