/**
 * 检查页右栏：导入到哪（单选 / 锁定）、用第一篇被选笔记示范导入后的样子、会一起带上的内容与问题。
 */

import { useMemo } from "react";
import { Input, Radio, RadioGroup, Switch } from "@tau/ui";
import { summarizePlan, type ImportPlan, type PlanDoc } from "@tau/content-import";
import useSettingStore from "@/stores/useSettingStore";
import type { Destination } from "./importFlow";
import { ProjectPlacePicker } from "./ProjectPlacePicker";
import type { ReviewFilter } from "./ContentTree";
import { useImportText } from "./useImportText";

type Kind = Destination["kind"];
const KINDS: Kind[] = ["new-project", "existing-project", "article", "card"];
const KIND_LABEL = {
  "new-project": "dest.newProject",
  "existing-project": "dest.existingProject",
  article: "dest.article",
  card: "dest.card",
} as const;
const KIND_HINT = {
  "new-project": "dest.newProjectHint",
  "existing-project": "dest.existingProjectHint",
  article: "dest.articleHint",
  card: "dest.cardHint",
} as const;

function ProjectNameInput({
  title,
  onChange,
}: {
  title: string;
  onChange: (title: string) => void;
}) {
  const { t } = useImportText();
  return (
    <label className="flex flex-col gap-1">
      <span className="text-ink-2 text-tau-meta font-semibold">{t("dest.projectName")}</span>
      <Input
        size="sm"
        value={title}
        aria-invalid={!title.trim() || undefined}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

function Sample({ doc, destination }: { doc: PlanDoc; destination: Destination }) {
  const { t, destination: destinationText } = useImportText();
  const tags =
    destination.kind === "card"
      ? [...(doc.folder.length ? [doc.folder.join("/")] : []), ...doc.sourceTags]
      : destination.kind === "article"
        ? [...(doc.folder.length ? [doc.folder[0]] : []), ...doc.sourceTags]
        : [];
  return (
    <section className="bg-hover text-tau-meta flex flex-col gap-1.5 rounded-[10px] px-3 py-2.5">
      <span className="text-ink-3 text-tau-tiny">{t("review.sample", { title: doc.title })}</span>
      {destination.kind === "card" || destination.kind === "article" ? (
        <div className="bg-surface shadow-card rounded-[8px] px-2.5 py-2">
          <div className="text-ink-1 truncate text-[13px] font-[650]">
            {destination.kind === "card" ? `# ${doc.title}` : doc.title}
          </div>
          {tags.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {tags.slice(0, 4).map(tag => (
                <span
                  key={tag}
                  className="bg-accent-soft text-accent-text text-tau-tiny rounded-full px-1.5"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="text-ink-2 leading-[1.75]">
          {destinationText(destination)}
          {doc.folder.map((segment, index) => (
            <div key={index} style={{ paddingLeft: (index + 1) * 12 }}>
              └ {segment}
            </div>
          ))}
          <div
            className="text-ink-1 font-semibold"
            style={{ paddingLeft: (doc.folder.length + 1) * 12 }}
          >
            └ {doc.title}
          </div>
        </div>
      )}
      <span className="text-ink-3 text-tau-tiny">
        {t(destination.kind === "card" ? "review.sampleCardNote" : "review.sampleProjectLinks")}
      </span>
    </section>
  );
}

function KeepLine({
  label,
  hint,
  value,
  problem,
  onProblem,
}: {
  label: string;
  hint?: string;
  value: string;
  problem?: string;
  onProblem?: () => void;
}) {
  return (
    <div className="text-tau-meta flex items-start gap-2.5 px-0.5 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="text-ink-1 block">{label}</span>
        {hint && <span className="text-ink-3 block">{hint}</span>}
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span className="text-ink-2 block">{value}</span>
        {problem && (
          <button type="button" className="text-warn block hover:underline" onClick={onProblem}>
            {problem}
          </button>
        )}
      </span>
    </div>
  );
}

export function DestinationPanel({
  plan,
  destination,
  locked,
  selected,
  tables,
  useSourceTags,
  onDestination,
  onSourceTags,
  onFilter,
}: {
  plan: ImportPlan;
  destination: Destination;
  locked: boolean;
  selected: ReadonlySet<number>;
  tables: ReadonlySet<string>;
  useSourceTags: boolean;
  onDestination: (destination: Destination) => void;
  onSourceTags: (value: boolean) => void;
  onFilter: (filter: ReviewFilter) => void;
}) {
  const { t, count, docs, destination: destinationText } = useImportText();
  const storage = useSettingStore(s =>
    s.setting.imageBed.active === "local" ? "local" : "plugin"
  );
  const summary = useMemo(() => summarizePlan(plan, new Set(selected)), [plan, selected]);
  const sample = useMemo(() => plan.docs.find(doc => selected.has(doc.key)), [plan, selected]);
  const hasTags = useMemo(() => plan.docs.some(doc => doc.sourceTags.length > 0), [plan]);

  const change = (kind: Kind) =>
    onDestination(
      kind === "new-project"
        ? {
            kind,
            title: destination.kind === "new-project" ? destination.title : plan.source.name,
          }
        : kind === "existing-project"
          ? destination.kind === "existing-project"
            ? destination
            : { kind }
          : { kind }
    );

  return (
    <aside className="flex min-h-0 flex-col gap-[18px] overflow-y-auto pr-[22px] pb-3 pl-[18px]">
      {locked ? (
        <section>
          <h3 className="text-ink-2 text-tau-body mb-1 font-semibold">{t("route.destination")}</h3>
          <div className="text-tau-meta px-0.5">
            <b className="text-ink-1 block">{destinationText(destination)}</b>
            <span className="text-ink-3">{t("dest.lockedHint")}</span>
          </div>
          {destination.kind === "new-project" && (
            <div className="mt-2">
              <ProjectNameInput
                title={destination.title}
                onChange={title => onDestination({ kind: "new-project", title })}
              />
            </div>
          )}
        </section>
      ) : (
        <section className="flex flex-col gap-2">
          <RadioGroup
            label={t("route.destination")}
            orientation="vertical"
            value={destination.kind}
            onValueChange={value => change(value as Kind)}
            className="[&>legend]:text-tau-body [&>legend]:text-ink-2 [&>legend]:font-semibold"
          >
            {KINDS.map(kind => (
              <Radio
                key={kind}
                value={kind}
                label={t(KIND_LABEL[kind])}
                description={t(KIND_HINT[kind])}
              />
            ))}
          </RadioGroup>
          {destination.kind === "new-project" && (
            <ProjectNameInput
              title={destination.title}
              onChange={title => onDestination({ kind: "new-project", title })}
            />
          )}
          {destination.kind === "existing-project" && (
            <ProjectPlacePicker
              value={
                destination.projectId !== undefined
                  ? {
                      projectId: destination.projectId,
                      projectTitle: destination.projectTitle ?? "",
                      parentItemId: destination.parentItemId,
                      parentTitle: destination.parentTitle,
                    }
                  : undefined
              }
              onChange={place => onDestination({ kind: "existing-project", ...place })}
            />
          )}
        </section>
      )}

      {sample && <Sample doc={sample} destination={destination} />}

      <section>
        <h3 className="text-ink-2 text-tau-body mb-0.5 font-semibold">{t("review.keep")}</h3>
        <KeepLine label={t("review.keepBody")} value={docs(summary.docCount, destination.kind)} />
        {(summary.assetCount > 0 || summary.missingAssetCount > 0) && (
          <KeepLine
            label={t("review.keepAssets")}
            hint={t(storage === "local" ? "review.keepAssetsLocal" : "review.keepAssetsPlugin")}
            value={count("count.assets", summary.assetCount)}
            problem={
              summary.missingAssetCount
                ? count("count.missing", summary.missingAssetCount)
                : undefined
            }
            onProblem={() => onFilter("issues")}
          />
        )}
        {(summary.linkCount > 0 || summary.unresolvedLinkCount > 0) && (
          <KeepLine
            label={t("review.keepLinks")}
            hint={t("review.keepLinksHint")}
            value={count("count.items", summary.linkCount)}
            problem={
              summary.unresolvedLinkCount
                ? count("count.unresolved", summary.unresolvedLinkCount)
                : undefined
            }
            onProblem={() => onFilter("issues")}
          />
        )}
        {plan.tables.length > 0 && (
          <KeepLine
            label={t("review.keepTables")}
            hint={t("review.keepTablesHint")}
            value={t("count.tables", {
              done: tables.size,
              total: plan.tables.length,
            })}
          />
        )}
        {(destination.kind === "article" || destination.kind === "card") && hasTags && (
          <label className="text-tau-meta flex items-center gap-2.5 px-0.5 py-1.5">
            <span className="min-w-0 flex-1">
              <span className="text-ink-1 block">{t("review.tags")}</span>
              <span className="text-ink-3 block">{t("review.tagsHint")}</span>
            </span>
            <Switch
              size="sm"
              checked={useSourceTags}
              aria-label={t("review.tags")}
              onCheckedChange={onSourceTags}
            />
          </label>
        )}
      </section>
    </aside>
  );
}
