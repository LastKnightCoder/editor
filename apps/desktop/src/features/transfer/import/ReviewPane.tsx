/**
 * 检查与去向：左决定导入哪些，右决定导入到哪、会变成什么样。
 * 窗口窄于 760px 时右栏收成去向摘要条，「更改」在窗口内切到去向面板。
 */

import { useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Button, cn } from "@tau/ui";
import type { ImportPlan } from "@tau/content-import";
import type { ReviewDraft } from "./importFlow";
import { ContentTree, type ReviewFilter } from "./ContentTree";
import { DestinationPanel } from "./DestinationPanel";
import { buildReviewModel } from "./reviewModel";
import { useImportText } from "./useImportText";

export function ReviewPane({
  plan,
  draft,
  locked,
  onDraft,
}: {
  plan: ImportPlan;
  draft: ReviewDraft;
  locked: boolean;
  onDraft: (patch: Partial<Omit<ReviewDraft, "dirty">>) => void;
}) {
  const { t, destination, docs } = useImportText();
  const model = useMemo(() => buildReviewModel(plan), [plan]);
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [destOpen, setDestOpen] = useState(false);
  const selectedCount = useMemo(() => {
    let n = 0;
    for (const key of draft.selected) if (model.docsByKey.has(key)) n++;
    return n;
  }, [draft.selected, model]);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="bg-hover text-tau-meta mx-[22px] mb-2 hidden items-center gap-2.5 rounded-[10px] px-3 py-2 @max-[760px]:flex">
        {destOpen ? (
          <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => setDestOpen(false)}>
            {t("common.back")}
          </Button>
        ) : (
          <>
            <span className="min-w-0 truncate tabular-nums">
              {t("review.destBar", { destination: destination(draft.destination) })} ·{" "}
              {docs(selectedCount, draft.destination.kind)}
            </span>
            {!locked && (
              <button
                type="button"
                className="text-accent-text ml-auto shrink-0 hover:underline"
                onClick={() => setDestOpen(true)}
              >
                {t("review.change")}
              </button>
            )}
          </>
        )}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] @max-[760px]:grid-cols-1">
        <div className={cn("flex min-h-0 flex-col", destOpen && "@max-[760px]:hidden")}>
          <ContentTree
            plan={plan}
            model={model}
            selected={draft.selected}
            tables={draft.tables}
            filter={filter}
            onFilter={setFilter}
            onSelected={selected => onDraft({ selected })}
            onTables={tables => onDraft({ tables })}
          />
        </div>
        <div className={cn("flex min-h-0 flex-col", !destOpen && "@max-[760px]:hidden")}>
          <DestinationPanel
            plan={plan}
            destination={draft.destination}
            locked={locked}
            selected={draft.selected}
            tables={draft.tables}
            useSourceTags={draft.useSourceTags}
            onDestination={value => onDraft({ destination: value })}
            onSourceTags={useSourceTags => onDraft({ useSourceTags })}
            onFilter={next => {
              setFilter(next);
              setDestOpen(false);
            }}
          />
        </div>
      </div>
    </div>
  );
}
