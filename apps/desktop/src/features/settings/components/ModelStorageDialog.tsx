import type { ReactNode } from "react";
import clsx from "clsx";
import {
  AlertCircle,
  Check,
  CircleCheck,
  Folder,
  FolderOpen,
  Info,
  RotateCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { Button, Dialog, DialogBody, ProgressBar, Spinner } from "@tau/ui";
import type {
  ModelStorageApplied,
  ModelStorageInspection,
  ModelStorageKind,
  ModelStorageProgress,
  ModelStorageSnapshot,
} from "@/commands/contracts/model-storage";
import { modelStorageText as t } from "./model-storage.i18n";
import {
  errorText,
  formatBytes,
  moveBlocker,
  nounOf,
  overallPercent,
  phaseIndex,
  phasesOf,
  phaseText,
  type ModelStorageMode,
  type ModelStoragePhase,
  type StorageFailure,
} from "./model-storage-flow";

export type ModelStorageStage = "confirm" | "run" | "done" | "fail";

const FAIL_TITLE: Record<string, Parameters<typeof t>[0]> = {
  busy: "fail.busy",
  "invalid-path": "fail.invalidPath",
  unavailable: "fail.unavailable",
  conflict: "fail.conflict",
  "source-changed": "fail.changed",
  "no-space": "fail.noSpace",
};
const STEP_LABEL: Record<ModelStoragePhase, Parameters<typeof t>[0]> = {
  checking: "step.checking",
  copying: "step.copying",
  verifying: "step.verifying",
  switching: "step.switching",
  cleaning: "step.cleaning",
};
/** 路径最后一段加粗：长路径断行后仍能看出落在哪个文件夹。 */
export function PathText({ path, className }: { path: string; className?: string }) {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return (
    <span className={clsx("font-tau-mono text-tau-sm text-ink-1 break-all", className)}>
      <span className="text-ink-2">{path.slice(0, index + 1)}</span>
      <span className="font-semibold">{path.slice(index + 1)}</span>
    </span>
  );
}

function Section({ heading, children }: { heading?: string; children: ReactNode }) {
  return (
    <section className="mb-4 last:mb-0">
      {heading && <h3 className="text-tau-meta text-ink-2 mb-1.5 px-0.5">{heading}</h3>}
      {children}
    </section>
  );
}

function Callout({ tone, children }: { tone: "warn" | "danger" | "info"; children: ReactNode }) {
  const Icon = tone === "info" ? Info : TriangleAlert;
  return (
    <div
      className={clsx(
        "rounded-tau-md text-tau-sm text-ink-1 mb-3 grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 px-3.5 py-2.5",
        tone === "warn" && "bg-warn-soft",
        tone === "danger" && "bg-danger-soft",
        tone === "info" && "border-line-1 border"
      )}
    >
      <Icon
        size={14}
        strokeWidth={1.75}
        className={clsx(
          "mt-[3px]",
          tone === "warn" ? "text-warn" : tone === "danger" ? "text-danger" : "text-ink-3"
        )}
      />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Route({ rows }: { rows: Array<{ label: string; path: string; note?: string }> }) {
  return (
    <div className="rounded-tau-md bg-surface shadow-card px-3.5 py-1">
      {rows.map(row => (
        <div
          key={row.label}
          className="border-line-2 grid grid-cols-[34px_minmax(0,1fr)] items-baseline gap-2.5 py-2 [&+&]:border-t"
        >
          <span className="text-tau-meta text-ink-2">{row.label}</span>
          <div>
            <PathText path={row.path} />
            {row.note && <p className="text-tau-meta text-ink-2 mt-px">{row.note}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Tree({
  inspection,
  mode,
}: {
  inspection: ModelStorageInspection;
  mode: ModelStorageMode;
}) {
  const names = [
    ...new Set([...inspection.models, ...inspection.conflicts, ...inspection.sourceModels]),
  ];
  const rows = names.flatMap(name => {
    let tag: ReactNode;
    if (inspection.conflicts.includes(name))
      tag = <span className="text-warn">{t("tree.conflict")}</span>;
    else if (inspection.models.includes(name))
      tag = (
        <span className="text-ok">
          {inspection.sourceModels.includes(name) && mode === "move"
            ? t("tree.hereSkip")
            : t("tree.here")}
        </span>
      );
    else if (mode === "move") tag = <span className="text-accent-text">{t("tree.copy")}</span>;
    else return [];
    return [{ name, tag }];
  });
  const root = inspection.target.split(/[\\/]/).pop();
  return (
    <div className="rounded-tau-md border-line-1 font-tau-mono text-ink-2 border px-3.5 py-2.5 text-[12px] leading-[1.75]">
      <div className="text-ink-1 flex flex-wrap items-center gap-2 font-semibold">
        <Folder size={13} strokeWidth={1.75} />
        {root}
        <span className="bg-accent-soft text-accent-text text-tau-micro rounded-full px-2 font-sans font-normal">
          {t("tree.root")}
        </span>
      </div>
      {rows.length ? (
        rows.map(row => (
          <div key={row.name} className="flex min-w-0 items-center gap-2 pl-[18px]">
            <span className="truncate">{row.name}</span>
            <span className="text-tau-micro shrink-0 font-sans">{row.tag}</span>
          </div>
        ))
      ) : (
        <div className="text-ink-3 pl-[18px]">{t("tree.empty")}</div>
      )}
    </div>
  );
}

function Choice({
  value,
  checked,
  disabled,
  title,
  description,
  facts,
  onSelect,
}: {
  value: ModelStorageMode;
  checked: boolean;
  disabled?: boolean;
  title: string;
  description: string;
  facts: ReactNode;
  onSelect: (value: ModelStorageMode) => void;
}) {
  return (
    <label
      className={clsx(
        "rounded-tau-md bg-surface grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] gap-x-3 gap-y-1 border px-3.5 py-3",
        "ease-tau-out transition-[border-color] duration-[140ms]",
        "has-[:focus-visible]:shadow-[var(--tau-focus-ring)]",
        checked ? "border-accent" : "border-line-1 hover:border-ink-3",
        disabled && "pointer-events-none opacity-55"
      )}
    >
      <input
        type="radio"
        name="model-storage-mode"
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onSelect(value)}
        className="border-line-1 checked:border-accent mt-[3px] size-4 cursor-pointer appearance-none rounded-full border-[1.5px] outline-none checked:border-[5px]"
      />
      <span className="text-tau-body text-ink-1 font-medium">{title}</span>
      <span className="text-tau-sm text-ink-2 col-start-2">{description}</span>
      <span className="text-tau-meta text-ink-2 col-start-2 mt-0.5 flex flex-wrap gap-x-3.5 gap-y-1">
        {facts}
      </span>
    </label>
  );
}

function Steps({
  phases,
  progress,
  stage,
  failedAt,
  retained,
  skipCopy,
}: {
  phases: ModelStoragePhase[];
  progress: ModelStorageProgress | null;
  stage: ModelStorageStage;
  failedAt?: number;
  retained?: number;
  skipCopy: boolean;
}) {
  const current = phaseIndex(phases, progress?.phase);
  return (
    <ol className="mt-1 mb-3.5 grid gap-0.5">
      {phases.map((phase, index) => {
        const state =
          stage === "done"
            ? retained && phase === "cleaning"
              ? "warn"
              : "done"
            : stage === "fail"
              ? index < (failedAt ?? 0)
                ? "done"
                : index === failedAt
                  ? "fail"
                  : "todo"
              : index < current
                ? "done"
                : index === current
                  ? "current"
                  : "todo";
        let note = "";
        if (phase === "copying" && state === "current" && progress)
          note = formatBytes(progress.copiedBytes) + " / " + formatBytes(progress.totalBytes);
        else if (phase === "copying" && skipCopy) note = t("step.noCopy");
        else if (phase === "cleaning" && state === "warn")
          note = t("step.retained", { count: retained ?? 0 });
        return (
          <li
            key={phase}
            className={clsx(
              "text-tau-body grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 px-0.5 py-1",
              state === "todo" && "text-ink-3",
              state === "done" && "text-ink-2",
              state === "current" && "text-ink-1 font-medium",
              state === "fail" && "text-danger font-medium",
              state === "warn" && "text-warn"
            )}
          >
            <span
              className={clsx(
                "text-ink-inverse grid size-[18px] place-items-center rounded-full text-[11px]",
                state === "todo" && "border-track text-ink-3 border-[1.5px]",
                state === "done" && "bg-ok",
                state === "fail" && "bg-danger",
                state === "warn" && "bg-warn"
              )}
            >
              {state === "done" ? (
                <Check size={11} strokeWidth={2.5} />
              ) : state === "fail" ? (
                <X size={11} strokeWidth={2.5} />
              ) : state === "warn" ? (
                "!"
              ) : state === "current" ? (
                <Spinner className="size-[14px]" />
              ) : (
                index + 1
              )}
            </span>
            <span>{t(STEP_LABEL[phase])}</span>
            <span className="text-tau-meta text-ink-2 font-normal">{note}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Result({
  tone,
  title,
  children,
}: {
  tone: "ok" | "warn" | "danger";
  title: string;
  children: ReactNode;
}) {
  const Icon = tone === "ok" ? CircleCheck : tone === "warn" ? TriangleAlert : AlertCircle;
  return (
    <div className="mb-3.5 flex items-start gap-3">
      <span
        className={clsx(
          "grid size-8 flex-none place-items-center rounded-full",
          tone === "ok" && "bg-hover text-ok",
          tone === "warn" && "bg-warn-soft text-warn",
          tone === "danger" && "bg-danger-soft text-danger"
        )}
      >
        <Icon size={16} strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <p className="text-tau-body-lg text-ink-1 font-semibold">{title}</p>
        <div className="text-tau-sm text-ink-2 mt-0.5">{children}</div>
      </div>
    </div>
  );
}

export interface ModelStorageDialogProps {
  open: boolean;
  kind: ModelStorageKind;
  snapshot: ModelStorageSnapshot | null;
  inspection: ModelStorageInspection;
  mode: ModelStorageMode;
  stage: ModelStorageStage;
  progress: ModelStorageProgress | null;
  applied: ModelStorageApplied | null;
  failure: StorageFailure | null;
  failedPhase: ModelStoragePhase | null;
  currentModel?: string;
  pending: boolean;
  onModeChange: (mode: ModelStorageMode) => void;
  onStart: () => void;
  onRepick: () => void;
  onUseParent: () => void;
  onRetry: () => void;
  onOpenNew: () => void;
  onOpenRetained: () => void;
  onClose: () => void;
}

export function ModelStorageDialog(props: ModelStorageDialogProps) {
  const { kind, snapshot, inspection, mode, stage, progress, applied, failure, currentModel } =
    props;
  const noun = nounOf(kind);
  const phases = phasesOf(inspection, mode);
  const skipCopy = inspection.copyBytes === 0;
  let title: string;
  let subtitle: string | undefined;
  let impact: string | undefined;
  let body: ReactNode;
  let footer: ReactNode;

  if (stage === "confirm") {
    const blocker = moveBlocker(inspection);
    const hasSource = inspection.sourceModels.length > 0;
    const parent = inspection.parentSuggestion;
    const skipped =
      inspection.sourceModels.length -
      inspection.sourceModels.filter(name => !inspection.models.includes(name)).length;
    const toCopy = inspection.sourceModels.length - skipped;
    const missing = currentModel && !inspection.models.includes(currentModel) ? currentModel : "";
    title = t("confirm.title", { noun });
    subtitle = t("confirm.subtitle");
    impact = mode === "move" && hasSource ? t("impact.background") : undefined;
    body = (
      <>
        <Section>
          <Route
            rows={[
              {
                label: t("route.now"),
                path: inspection.directory,
                note: snapshot?.models.length
                  ? t("route.models", {
                      count: snapshot.models.length,
                      size: snapshot.totalBytes === null ? "—" : formatBytes(snapshot.totalBytes),
                    })
                  : t("route.empty"),
              },
              {
                label: t("route.to"),
                path: inspection.target,
                note:
                  inspection.targetFreeBytes === null
                    ? undefined
                    : t("route.free", { size: formatBytes(inspection.targetFreeBytes) }),
              },
            ]}
          />
        </Section>
        {parent && (
          <Callout tone="warn">
            <p className="font-semibold">{t("parent.title")}</p>
            <p>{t("parent.body", { path: parent })}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button size="sm" onClick={props.onUseParent} loading={props.pending}>
                {t("parent.use", { name: parent.split(/[\\/]/).pop() ?? parent })}
              </Button>
            </div>
          </Callout>
        )}
        {inspection.sourceError && <Callout tone="warn">{t("source.unavailable")}</Callout>}
        <Section heading={t("tree.heading")}>
          <Tree inspection={inspection} mode={mode} />
        </Section>
        {!parent && (
          <Section heading={hasSource ? t("choice.heading") : t("next.heading")}>
            {hasSource ? (
              <div role="radiogroup" aria-label={t("choice.heading")} className="grid gap-2">
                <Choice
                  value="move"
                  checked={mode === "move"}
                  disabled={Boolean(blocker)}
                  title={t("choice.move")}
                  description={
                    toCopy ? t("choice.moveDesc", { count: toCopy }) : t("choice.moveVerify")
                  }
                  onSelect={props.onModeChange}
                  facts={
                    blocker?.kind === "no-space" ? (
                      <span className="text-warn">
                        {t("choice.noSpace", {
                          need: formatBytes(inspection.copyBytes),
                          free: formatBytes(blocker.free),
                        })}
                      </span>
                    ) : blocker?.kind === "conflict" ? (
                      <span className="text-warn">
                        {t("choice.conflict", { names: blocker.names.join("、") })}
                      </span>
                    ) : (
                      <>
                        <span>{t("choice.need", { size: formatBytes(inspection.copyBytes) })}</span>
                        {inspection.targetFreeBytes !== null && (
                          <span>
                            {t("choice.targetFree", {
                              size: formatBytes(inspection.targetFreeBytes),
                            })}
                          </span>
                        )}
                        {skipped > 0 && <span>{t("choice.skipped", { count: skipped })}</span>}
                      </>
                    )
                  }
                />
                <Choice
                  value="use"
                  checked={mode === "use"}
                  title={t("choice.use")}
                  description={t("choice.useDesc")}
                  onSelect={props.onModeChange}
                  facts={
                    <>
                      <span>
                        {inspection.models.length
                          ? t("choice.found", { count: inspection.models.length })
                          : t("choice.noneFound")}
                      </span>
                      {missing ? (
                        <span className="text-warn">
                          {t("choice.currentMissing", { model: missing })}
                        </span>
                      ) : (
                        inspection.models.length > 0 && <span>{t("choice.currentHere")}</span>
                      )}
                    </>
                  }
                />
              </div>
            ) : (
              <Callout tone="info">{t("next.empty", { noun })}</Callout>
            )}
          </Section>
        )}
        <Section heading={t("keep.heading")}>
          <ul className="text-tau-sm text-ink-2 grid gap-1 px-0.5">
            {[t("keep.model"), t(`kind.${kind}.keep`), t("keep.device")].map(line => (
              <li key={line} className="flex gap-2">
                <Check size={12} strokeWidth={2} className="text-ok mt-1 flex-none" />
                {line}
              </li>
            ))}
          </ul>
        </Section>
      </>
    );
    const primary = !hasSource
      ? t("action.setDownload")
      : mode === "move"
        ? t("action.move")
        : t("action.use");
    footer = (
      <>
        <Button variant="ghost" onClick={props.onRepick} disabled={props.pending}>
          {t("action.repick")}
        </Button>
        <Button onClick={props.onClose}>{t("action.cancel")}</Button>
        <Button
          variant="primary"
          disabled={Boolean(parent) || (mode === "move" && Boolean(blocker))}
          onClick={props.onStart}
        >
          {primary}
        </Button>
      </>
    );
  } else if (stage === "run") {
    const percent = overallPercent(progress);
    title = mode === "move" ? t("run.titleMove", { noun }) : t("run.titleUse");
    subtitle = t("run.subtitle", { path: inspection.target });
    impact = t("run.impact");
    body = (
      <>
        <div className="rounded-tau-md bg-surface shadow-card mb-3.5 px-4 py-3.5">
          <div className="text-tau-sm text-ink-2 mb-2 flex justify-between gap-2.5">
            <span role="status" className="text-ink-1 font-medium">
              {phaseText(progress)}
            </span>
            <span className="tabular-nums">{Math.floor(percent)}%</span>
          </div>
          <ProgressBar value={percent} label={phaseText(progress)} />
        </div>
        <Steps phases={phases} progress={progress} stage={stage} skipCopy={skipCopy} />
        <Callout tone="info">{t("run.note")}</Callout>
      </>
    );
    footer = (
      <Button variant="primary" onClick={props.onClose}>
        {t("action.background")}
      </Button>
    );
  } else if (stage === "done" && applied) {
    const retained = applied.retainedDirectories;
    title = retained.length ? t("retained.title") : t("done.title");
    const missing =
      mode === "use" && currentModel && !inspection.models.includes(currentModel)
        ? currentModel
        : "";
    const summary = !inspection.sourceModels.length
      ? t("done.empty")
      : mode === "move"
        ? t("done.move", { count: inspection.sourceModels.length })
        : t("done.use", { count: inspection.models.length });
    body = retained.length ? (
      <>
        <Result tone="warn" title={t("done.headline", { noun })}>
          {t("retained.body", { count: retained.length })}
        </Result>
        <Steps
          phases={phases}
          progress={progress}
          stage={stage}
          retained={retained.length}
          skipCopy={skipCopy}
        />
        <Section heading={t("retained.heading")}>
          <ul className="rounded-tau-md bg-surface shadow-card grid gap-1 px-3.5 py-2.5">
            {retained.map(path => (
              <li key={path}>
                <PathText path={path} className="text-[12px]" />
              </li>
            ))}
          </ul>
        </Section>
      </>
    ) : (
      <>
        <Result tone="ok" title={t("done.headline", { noun })}>
          {summary}
          {t("done.unchanged")}
        </Result>
        <Route rows={[{ label: t("done.location"), path: applied.directory }]} />
        {missing && (
          <div className="mt-3">
            <Callout tone="warn">{t("done.missing", { model: missing })}</Callout>
          </div>
        )}
      </>
    );
    footer = (
      <>
        <Button
          icon={FolderOpen}
          onClick={retained.length ? props.onOpenRetained : props.onOpenNew}
        >
          {retained.length ? t("ui.openRetained") : t("action.openNew")}
        </Button>
        <Button variant="primary" onClick={props.onClose}>
          {t("action.done")}
        </Button>
      </>
    );
  } else {
    const current = failure ?? { code: "io", detail: "" };
    const failedAt = phaseIndex(phases, props.failedPhase ?? undefined);
    title = t("fail.title");
    body = (
      <>
        <Result tone="danger" title={t(FAIL_TITLE[current.code] ?? "fail.io")}>
          <p role="alert">{errorText(current)}</p>
          {current.detail && (
            <p className="font-tau-mono text-ink-3 mt-1 text-[11.5px] break-all">
              {current.detail}
            </p>
          )}
        </Result>
        <Steps
          phases={phases}
          progress={progress}
          stage="fail"
          failedAt={failedAt}
          skipCopy={skipCopy}
        />
        <Callout tone="info">{t("fail.kept", { path: inspection.directory })}</Callout>
      </>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={props.onClose}>
          {t("action.close")}
        </Button>
        <Button onClick={props.onRepick} disabled={props.pending}>
          {t("action.repick")}
        </Button>
        <Button variant="primary" icon={RotateCw} onClick={props.onRetry} loading={props.pending}>
          {t("action.retry")}
        </Button>
      </>
    );
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={open => !open && props.onClose()}
      title={title}
      subtitle={subtitle}
      impact={impact}
      width={600}
      footer={footer}
    >
      <DialogBody>{body}</DialogBody>
    </Dialog>
  );
}
