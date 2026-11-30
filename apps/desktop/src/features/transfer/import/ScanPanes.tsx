/**
 * 检查前后的过渡态：扫描中（有总数才画比例）、扫描失败或空来源、多格式候选。
 */

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button, Radio, RadioGroup } from "@tau/ui";
import type { ImportFormatCandidate } from "@/services/import-scan";
import type { ScanFailure } from "./importFlow";
import { importerName, useLocalImporters } from "./SourcePane";
import { useImportText } from "./useImportText";

export function ScanningPane({
  done,
  total,
  online,
}: {
  done: number;
  total: number;
  online?: string;
}) {
  const { t, number } = useImportText();
  const known = total > 0;
  return (
    <div
      className="text-ink-2 flex flex-1 flex-col items-center justify-center gap-2.5 px-6 pb-10 text-center"
      aria-live="polite"
    >
      <div className="text-ink-1 text-[15px] font-semibold tabular-nums">
        {online ? t("scan.online", { provider: online }) : t("scan.title")}
        {" · "}
        {known
          ? t("scan.progress", { done: number(done), total: number(total) })
          : t("scan.count", { done: number(done) })}
      </div>
      <div
        role="progressbar"
        aria-label={t("scan.title")}
        aria-valuemin={known ? 0 : undefined}
        aria-valuemax={known ? total : undefined}
        aria-valuenow={known ? done : undefined}
        className="bg-track relative h-1 w-[280px] overflow-hidden rounded-full"
      >
        {known ? (
          <i
            className="bg-accent block h-full rounded-full transition-[width] duration-200"
            style={{ width: `${Math.min(100, (done / total) * 100)}%` }}
          />
        ) : (
          <i className="bg-accent animate-progress-flow absolute inset-y-0 block w-1/3 rounded-full" />
        )}
      </div>
      <div className="text-ink-3 text-tau-meta">{t(online ? "scan.onlineHint" : "scan.hint")}</div>
    </div>
  );
}

const BUDGET = /预算|超过|超出|十万|budget|limit/i;

export function ScanFailedPane({
  failure,
  onChangeFormat,
  onChangeSource,
}: {
  failure: ScanFailure;
  onChangeFormat?: () => void;
  onChangeSource: () => void;
}) {
  const { t, count } = useImportText();
  const importers = useLocalImporters();
  const formatName =
    failure.kind === "empty"
      ? importerName(
          failure.dialect,
          importers.find(item => item.id === failure.dialect)?.name ?? failure.dialect,
          t("format.generic")
        )
      : "";
  return (
    <div className="flex min-h-0 max-w-[640px] flex-col gap-3 overflow-y-auto px-[22px] pt-1">
      <div
        role="alert"
        className="bg-warn-soft text-ink-1 text-tau-meta flex gap-2.5 rounded-[10px] px-3 py-2.5"
      >
        <AlertTriangle className="text-warn mt-0.5 size-[15px] shrink-0" strokeWidth={1.75} />
        <div className="min-w-0">
          <b className="block">
            {t(failure.kind === "empty" ? "scan.emptyTitle" : "scan.failedTitle")}
          </b>
          <span className="text-ink-2">
            {failure.kind === "empty"
              ? count("scan.emptyHint", failure.fileCount, { format: formatName })
              : t(BUDGET.test(failure.message) ? "scan.budgetHint" : "scan.failedHint")}
          </span>
          {failure.kind === "error" && (
            <details className="mt-1.5">
              <summary className="text-ink-3 cursor-pointer">{t("common.details")}</summary>
              <span className="font-tau-mono text-ink-2 break-all">{failure.message}</span>
            </details>
          )}
          <div className="mt-2 flex gap-1.5">
            {onChangeFormat && (
              <Button size="sm" onClick={onChangeFormat}>
                {t("scan.changeFormat")}
              </Button>
            )}
            <Button size="sm" onClick={onChangeSource}>
              {t("scan.changeSource")}
            </Button>
          </div>
        </div>
      </div>
      {failure.kind === "empty" && failure.diagnostics.length > 0 && (
        <section>
          <h4 className="text-ink-2 text-tau-body mb-1 font-semibold">{t("scan.notes")}</h4>
          <ul className="text-ink-2 text-tau-meta ml-[18px] list-disc">
            {failure.diagnostics.slice(0, 50).map((item, index) => (
              <li key={index} className="break-all">
                <span className="font-tau-mono">{item.sourceId}</span>：{item.message}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** 多个确定匹配时的候选；「都不是」展开其余本地格式 */
export function FormatPickPane({
  candidates,
  value,
  onChange,
}: {
  candidates: ImportFormatCandidate[];
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useImportText();
  const importers = useLocalImporters();
  const [more, setMore] = useState(candidates.length === 0);
  const rest = importers.filter(item => !candidates.some(candidate => candidate.id === item.id));
  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-[22px] pt-1">
      <div>
        <div className="text-ink-1 text-[15px] font-semibold">
          {t(candidates.length ? "format.pickTitle" : "format.chooseTitle")}
        </div>
        <div className="text-ink-3 text-tau-meta">{t("format.pickHint")}</div>
      </div>
      <RadioGroup
        label={t("route.format")}
        orientation="vertical"
        value={value}
        onValueChange={onChange}
        className="[&>legend]:sr-only"
      >
        {candidates.map(candidate => (
          <Radio
            key={candidate.id}
            value={candidate.id}
            label={importerName(candidate.id, candidate.name, t("format.generic"))}
            description={candidate.reason}
          />
        ))}
        {more &&
          rest.map(item => (
            <Radio
              key={item.id}
              value={item.id}
              label={importerName(item.id, item.name, t("format.generic"))}
            />
          ))}
      </RadioGroup>
      {!more && rest.length > 0 && (
        <button
          type="button"
          className="text-ink-3 text-tau-meta self-start hover:underline"
          onClick={() => setMore(true)}
        >
          {t("format.other")}
        </button>
      )}
    </div>
  );
}
