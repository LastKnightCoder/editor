/**
 * 导入窗口：选来源 → 检查并决定去向 → 导入与结果，标题下常驻路线句。
 * 导入或撤销进行中锁定窗口；检查阶段关闭只释放只读来源。所有入口经 app/transferStore 打开。
 */

import { useId, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { Square, Undo2 } from "lucide-react";
import { Button, ConfirmDialog, Dialog, Menu } from "@tau/ui";
import { usePage } from "@/page/PageProvider";
import type { ImportWizardRequest } from "@/app/transferStore";
import { useImportHistoryStore } from "@/stores/useImportHistoryStore";
import { canClose, destinationReady, type FlowState } from "./importFlow";
import { requestDestination, useImportSession } from "./useImportSession";
import { RouteLine, type RouteSegment } from "./RouteLine";
import { SourcePane, importerName, useLocalImporters } from "./SourcePane";
import { OnlineConnectPane } from "./OnlineConnectPane";
import { FormatPickPane, ScanFailedPane, ScanningPane } from "./ScanPanes";
import { ReviewPane } from "./ReviewPane";
import { RunPane } from "./RunPane";
import { ResultPane, verdictOf } from "./ResultPane";
import { useUndoImport } from "./useUndoImport";
import { useImportText } from "./useImportText";
import { importedKind } from "./resultKind";

const PROVIDER_NAME = { airtable: "Airtable", notion: "Notion" } as const;

const sourceName = (state: FlowState) => {
  if (!("source" in state)) return undefined;
  if (state.stage === "review") return state.plan.source.name;
  const source = state.source;
  if (source.kind === "online") return PROVIDER_NAME[source.provider];
  const first = typeof source.input === "string" ? source.input : source.input[0];
  const name = first.split(/[\\/]/).filter(Boolean).pop() ?? first;
  return typeof source.input === "string" || source.input.length === 1
    ? name
    : `${name} +${source.input.length - 1}`;
};

export function ImportDialog({
  request,
  onClose,
}: {
  request: ImportWizardRequest;
  onClose: () => void;
}) {
  const text = useImportText();
  const { t, docs, count } = text;
  const { navigator } = usePage();
  const session = useImportSession(request);
  const { state } = session;
  const importers = useLocalImporters();
  const formId = useId();
  const [formatChoice, setFormatChoice] = useState<string>();
  const [pendingChange, setPendingChange] = useState<
    { kind: "source" } | { kind: "format"; dialect: string } | null
  >(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const lockedDestination = requestDestination(request);
  const destinationLocked = !!lockedDestination;

  const outcome = state.stage === "done" ? state.outcome : undefined;
  const storedRecord = useImportHistoryStore(s =>
    outcome?.recordId ? s.records.find(record => record.id === outcome.recordId) : undefined
  );
  const record = storedRecord ?? outcome?.record;
  const undo = useUndoImport(onClose);
  const locked = !canClose(state) || undo.running;

  const close = () => {
    if (!locked) onClose();
  };

  const changeSource = () => {
    if (state.stage === "review" && state.draft.dirty) setPendingChange({ kind: "source" });
    else session.backToPick();
  };

  const changeFormat = (dialect: string) => {
    if (state.stage === "review" && dialect === state.plan.dialect) return;
    if (state.stage === "review" && state.draft.dirty)
      setPendingChange({ kind: "format", dialect });
    else session.rescan(dialect);
  };

  /* ---------- 路线句 ---------- */

  const formatName = (id: string) =>
    importerName(id, importers.find(item => item.id === id)?.name ?? id, t("format.generic"));
  const online = "source" in state && state.source.kind === "online";
  const editable = state.stage === "review" || state.stage === "failed" || state.stage === "format";

  const sourceSegment: RouteSegment | undefined =
    "source" in state
      ? {
          label: t("route.source"),
          value: sourceName(state) ?? "",
          onClick: editable || state.stage === "scan" ? changeSource : undefined,
        }
      : undefined;

  const currentDialect =
    state.stage === "review"
      ? state.plan.dialect
      : state.stage === "failed"
        ? state.dialect
        : undefined;
  const formatMenu = (button: ReactNode) => (
    <Menu trigger={button as ReactElement} className="w-[280px]">
      <Menu.RadioGroup value={currentDialect} onValueChange={changeFormat}>
        {importers.map(item => (
          <Menu.RadioItem key={item.id} value={item.id}>
            {formatName(item.id)}
            {item.owner !== "tau" ? ` · ${t("source.plugin")}` : ""}
            {state.stage === "review" && !state.dialect && item.id === state.plan.dialect
              ? ` · ${t("format.auto")}`
              : ""}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
      {state.stage === "review" && state.draft.dirty && (
        <>
          <Menu.Separator />
          <Menu.Group>{t("format.reset")}</Menu.Group>
        </>
      )}
    </Menu>
  );
  const formatSegment: RouteSegment | undefined =
    online || !("source" in state)
      ? undefined
      : state.stage === "scan"
        ? {
            label: t("route.format"),
            value: state.dialect ? formatName(state.dialect) : t("route.detecting"),
            muted: true,
          }
        : currentDialect
          ? state.stage === "run" || state.stage === "done"
            ? { label: t("route.format"), value: formatName(currentDialect), muted: true }
            : { label: t("route.format"), value: formatName(currentDialect), render: formatMenu }
          : undefined;

  const destinationValue =
    state.stage === "review" || state.stage === "run"
      ? text.destination(state.draft.destination)
      : state.stage === "done"
        ? text.destination(state.outcome.destination)
        : lockedDestination
          ? text.destination(lockedDestination)
          : t("route.pending");
  const destinationSegment: RouteSegment | undefined =
    "source" in state || lockedDestination
      ? {
          label: t("route.destination"),
          value: destinationValue,
          locked: destinationLocked && state.stage !== "run" && state.stage !== "done",
          muted:
            !lockedDestination &&
            !(state.stage === "review" || state.stage === "run" || state.stage === "done"),
        }
      : undefined;

  /* ---------- 正文与应答区 ---------- */

  const review = state.stage === "review" ? state : undefined;
  const selectedDocs = review
    ? review.plan.docs.filter(doc => review.draft.selected.has(doc.key)).length
    : 0;
  const canStart =
    !!review &&
    destinationReady(review.draft.destination) &&
    (selectedDocs > 0 || review.draft.tables.size > 0);
  const startLabel = review
    ? selectedDocs > 0
      ? t(review.draft.destination.kind === "card" ? "action.import.cards" : "action.import.docs", {
          count: selectedDocs,
          amount: text.number(selectedDocs),
        })
      : count("action.import.tables", review.draft.tables.size)
    : "";

  const openResult = () => {
    if (!outcome) return;
    const { result, destination } = outcome;
    const kind = importedKind(result);
    onClose();
    if (kind === "databases") {
      navigator.push("databases");
      return;
    }
    const projectId =
      result.projectId ??
      (destination.kind === "existing-project" ? destination.projectId : undefined);
    if (result.target === "project" && projectId !== undefined)
      navigator.push(
        "project-detail",
        destination.kind === "existing-project" && destination.parentItemId !== undefined
          ? { id: projectId, itemId: destination.parentItemId }
          : { id: projectId }
      );
    else navigator.push(result.target === "article" ? "articles" : "cards");
  };

  let body: ReactNode = null;
  let footer: ReactNode = null;
  let impact: string | undefined;
  let title = t("dialog.title");

  if (state.stage === "pick") {
    body = <SourcePane onPick={session.pickLocal} onConnect={session.openConnect} />;
    impact = t("source.impact");
    footer = (
      <Button size="sm" onClick={close}>
        {t("common.cancel")}
      </Button>
    );
  } else if (state.stage === "connect") {
    title = t(`online.${state.provider}.title`);
    body = (
      <OnlineConnectPane
        key={state.provider}
        provider={state.provider}
        error={state.error}
        formId={formId}
        initial={session.onlineInitial(state.provider)}
        onSubmit={(source, token) => session.connectOnline(state.provider, source, token)}
      />
    );
    footer = (
      <>
        <Button size="sm" variant="ghost" className="mr-auto" onClick={session.backToPick}>
          {t("common.back")}
        </Button>
        <Button size="sm" variant="primary" type="submit" form={formId}>
          {t(state.error ? "online.reconnect" : "online.connect")}
        </Button>
      </>
    );
  } else if (state.stage === "scan") {
    body = (
      <ScanningPane
        done={state.done}
        total={state.total}
        online={state.source.kind === "online" ? PROVIDER_NAME[state.source.provider] : undefined}
      />
    );
    impact = t("source.impact");
    const source = state.source;
    footer =
      source.kind === "online" ? (
        <Button size="sm" onClick={() => session.openConnect(source.provider)}>
          {t("scan.stopOnline")}
        </Button>
      ) : (
        <Button size="sm" onClick={session.backToPick}>
          {t("scan.changeSource")}
        </Button>
      );
  } else if (state.stage === "format") {
    const value = formatChoice ?? state.candidates[0]?.id ?? "";
    body = (
      <FormatPickPane candidates={state.candidates} value={value} onChange={setFormatChoice} />
    );
    impact = t("source.impact");
    footer = (
      <>
        <Button size="sm" onClick={session.backToPick}>
          {t("scan.changeSource")}
        </Button>
        <Button size="sm" variant="primary" disabled={!value} onClick={() => session.rescan(value)}>
          {t("format.useCandidate", { name: formatName(value) })}
        </Button>
      </>
    );
  } else if (state.stage === "failed") {
    body = (
      <ScanFailedPane
        failure={state.failure}
        onChangeFormat={importers.length > 1 ? session.chooseFormat : undefined}
        onChangeSource={session.backToPick}
      />
    );
    footer = (
      <Button size="sm" onClick={close}>
        {t("common.close")}
      </Button>
    );
  } else if (state.stage === "review") {
    body = (
      <ReviewPane
        plan={state.plan}
        draft={state.draft}
        locked={destinationLocked}
        onDraft={session.updateDraft}
      />
    );
    impact = t("review.impact");
    footer = (
      <>
        <Button size="sm" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!canStart}
          onClick={() => void session.start()}
        >
          {startLabel}
        </Button>
      </>
    );
  } else if (state.stage === "run") {
    body = (
      <RunPane
        plan={state.plan}
        draft={state.draft}
        progress={state.progress}
        committed={state.committed}
      />
    );
    footer = (
      <Button
        size="sm"
        icon={Square}
        loading={state.stopping}
        loadingText={t("run.stopping")}
        onClick={() => setConfirmStop(true)}
      >
        {t("run.stop")}
      </Button>
    );
  } else if (outcome) {
    const verdict = verdictOf(outcome);
    body = <ResultPane outcome={outcome} undo={undo.state} />;
    impact = undo.running
      ? t("dialog.undoLocked")
      : record
        ? t(outcome.historySaved ? "result.historySaved" : "result.historyFailed")
        : undefined;
    const kind = importedKind(outcome.result) ?? outcome.result.target;
    footer = (
      <>
        {record && verdict !== "nothing" && (
          <Button
            size="sm"
            variant="ghost"
            icon={Undo2}
            className="mr-auto"
            disabled={undo.running}
            onClick={() => (undo.state.phase === "partial" ? undo.retry(record) : undo.ask(record))}
          >
            {undo.state.phase === "partial"
              ? count("undo.retry", undo.state.remaining)
              : t("undo.action")}
          </Button>
        )}
        {verdict === "failed" ? (
          <Button
            size="sm"
            disabled={undo.running}
            onClick={() =>
              state.source.kind === "online"
                ? session.openConnect(state.source.provider)
                : session.rescan(undefined)
            }
          >
            {t("result.retry")}
          </Button>
        ) : (
          <Button size="sm" disabled={undo.running} onClick={close}>
            {t("common.close")}
          </Button>
        )}
        {verdict === "nothing" ? (
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              state.source.kind === "online"
                ? session.openConnect(state.source.provider)
                : session.rescan(undefined)
            }
          >
            {t("result.rescan")}
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={undo.running} onClick={openResult}>
            {t(`result.open.${kind}`)}
          </Button>
        )}
      </>
    );
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canStart) {
      event.preventDefault();
      void session.start();
    }
  };

  const runState = state.stage === "run" ? state : undefined;
  const wide = state.stage === "review" || state.stage === "run";

  return (
    <>
      <Dialog
        open
        title={title}
        onOpenChange={next => !next && close()}
        locked={locked}
        width={wide ? 920 : 680}
        height={wide ? 640 : undefined}
        subtitle={locked ? t(undo.running ? "dialog.undoLocked" : "dialog.locked") : undefined}
        impact={impact}
        footer={footer}
        onKeyDown={onKeyDown}
        className="max-w-[calc(100vw-2rem)]"
      >
        <RouteLine source={sourceSegment} format={formatSegment} destination={destinationSegment} />
        <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      </Dialog>
      {undo.confirm}
      <ConfirmDialog
        open={pendingChange !== null}
        onOpenChange={open => !open && setPendingChange(null)}
        title={t(
          pendingChange?.kind === "format" ? "review.changeFormatTitle" : "review.changeSourceTitle"
        )}
        description={t(
          pendingChange?.kind === "format" ? "review.changeFormatBody" : "review.changeSourceBody"
        )}
        cancelText={t("review.changeSourceKeep")}
        confirmText={t(
          pendingChange?.kind === "format"
            ? "review.changeFormatConfirm"
            : "review.changeSourceConfirm"
        )}
        onConfirm={() => {
          const change = pendingChange;
          setPendingChange(null);
          if (change?.kind === "format") session.rescan(change.dialect);
          else if (change) session.backToPick();
        }}
      />
      <ConfirmDialog
        open={confirmStop && !!runState}
        onOpenChange={setConfirmStop}
        title={t("stop.title")}
        description={
          runState && (
            <div className="flex flex-col gap-1.5">
              <p>
                {t("stop.body", {
                  done: docs(runState.committed.docs, runState.draft.destination.kind),
                  rest: docs(
                    Math.max(
                      0,
                      runState.plan.docs.filter(doc => runState.draft.selected.has(doc.key))
                        .length - runState.committed.docs
                    ),
                    runState.draft.destination.kind
                  ),
                })}
              </p>
            </div>
          )
        }
        impact={t("stop.impact")}
        cancelText={t("stop.keep")}
        confirmText={t("stop.confirm")}
        onConfirm={session.stop}
      />
    </>
  );
}
