/**
 * 导入结果：结论句 + 关键数字 + 分组提醒 + 撤销状态。
 * 停止或中断时先说保住了什么，再说原因；第一次写入前失败时说明资料库没有改动。
 */

import { AlertTriangle, Check, Info } from "lucide-react";
import { cn } from "@tau/ui";
import type { ImportOutcome } from "./importFlow";
import { IssueGroups } from "./IssueGroups";
import { UndoStatus } from "./UndoStatus";
import type { UndoState } from "./useUndoImport";
import { useImportText } from "./useImportText";
import { importedKind } from "./resultKind";

export type Verdict = "ok" | "stopped" | "failed" | "nothing";

export const verdictOf = ({ result }: ImportOutcome): Verdict =>
  !importedKind(result) && result.stopped
    ? "nothing"
    : result.stopped === "canceled"
      ? "stopped"
      : result.stopped === "failed"
        ? "failed"
        : "ok";

const reasonOf = (error?: string) =>
  !error
    ? undefined
    : /资料库连接已变化|connection/i.test(error)
      ? "connection"
      : /来源资源已变化/.test(error)
        ? "sourceChanged"
        : "other";

export function ResultPane({ outcome, undo }: { outcome: ImportOutcome; undo: UndoState }) {
  const { t, count, number, destination, docs } = useImportText();
  const { result } = outcome;
  const verdict = verdictOf(outcome);
  const kind = importedKind(result);
  const where = destination(outcome.destination);
  const reason = reasonOf(result.error);
  const progress = {
    done: number(result.docCount),
    total: docs(outcome.planned, outcome.destination.kind),
  };

  const title =
    verdict === "ok"
      ? kind === "databases"
        ? count("result.okTables", result.databaseIds.length)
        : t("result.ok", {
            docs: docs(result.docCount, outcome.destination.kind),
            destination: where,
          })
      : verdict === "stopped"
        ? t("result.stopped", progress)
        : verdict === "failed"
          ? t("result.failed", progress)
          : t(result.stopped === "canceled" ? "result.nothingStopped" : "result.nothing");
  const subtitle =
    verdict === "ok"
      ? result.issues.length
        ? count("result.okIssues", result.issues.length)
        : t("result.okClean")
      : verdict === "stopped"
        ? t("result.stoppedHint", { destination: where })
        : verdict === "failed"
          ? t("result.failedHint", { destination: where })
          : t("result.nothingHint");
  const facts: Array<[number, string]> =
    verdict === "nothing"
      ? []
      : [
          [result.docCount, t("result.docs")],
          [result.assetCount, t("result.assets")],
          [result.linkCount, t("result.links")],
          ...(result.databaseIds.length
            ? [[result.databaseIds.length, t("result.tables")] as [number, string]]
            : []),
        ];
  const Badge = verdict === "ok" ? Check : verdict === "stopped" ? Info : AlertTriangle;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-[22px] pt-1 pb-2.5">
      <div className="flex items-start gap-3.5">
        <span
          className={cn(
            "grid size-[34px] shrink-0 place-items-center rounded-full",
            verdict === "ok" && "bg-ok-soft text-ok",
            verdict === "stopped" && "bg-warn-soft text-warn",
            (verdict === "failed" || verdict === "nothing") && "bg-danger-soft text-danger"
          )}
        >
          <Badge className="size-[18px]" strokeWidth={2} />
        </span>
        <div className="min-w-0">
          <h3 className="text-ink-1 text-[18px] leading-snug font-[650] tabular-nums">{title}</h3>
          <p className="text-ink-2 mt-0.5">{subtitle}</p>
        </div>
      </div>
      {facts.length > 0 && (
        <dl className="flex flex-wrap gap-x-7 gap-y-1.5 pl-12">
          {facts.map(([value, label]) => (
            <div key={label} className="flex flex-col-reverse">
              <dt className="text-ink-3 text-tau-meta">{label}</dt>
              <dd className="text-ink-1 text-[16px] font-[650] tabular-nums">{number(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {result.error && (
        <div className="bg-danger-soft text-tau-meta ml-12 rounded-[10px] px-3 py-2.5">
          <b className="text-ink-1 block">{t(`result.reason.${reason ?? "other"}`)}</b>
          {reason === "sourceChanged" && (
            <span className="text-ink-2 block">{t("result.reason.sourceChangedHint")}</span>
          )}
          {verdict === "failed" && (
            <span className="text-ink-2 block">{t("result.retryHint")}</span>
          )}
          <details className="mt-1.5">
            <summary className="text-ink-3 cursor-pointer">{t("common.details")}</summary>
            <span className="font-tau-mono text-ink-2 break-all">{result.error}</span>
          </details>
        </div>
      )}
      {undo.phase !== "idle" && (
        <div className="ml-12">
          <UndoStatus state={undo} />
        </div>
      )}
      {result.issues.length > 0 && (
        <div className="ml-12">
          <IssueGroups issues={result.issues} />
        </div>
      )}
    </div>
  );
}
