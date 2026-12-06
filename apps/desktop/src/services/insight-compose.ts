import { insightActionText as actionText } from "@/services/insight-actions.i18n";
import type { Descendant } from "slate";
import { insightAction } from "@/commands/insight-actions";
import { DEFAULT_ARTICLE_CONTENT } from "@/constants";
import { queryClient } from "@/queryClient";
import { knowledgeMarkKey } from "@/types/insight-actions";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import { captureInsightScope } from "./insight-scope";
import { openEntity } from "./open-content";
import { releasePatternCardDraft } from "./pattern-card";

export async function startComposeFromInsight(
  nodeId: number,
  mark: KnowledgeMark,
  draft?: { cardId: number; content: Descendant[] }
): Promise<number> {
  const scope = captureInsightScope();
  const { prepareNewContent } = await import("./editorKit");
  scope.assertCurrent();
  const document = await prepareNewContent(
    structuredClone(draft?.content ?? DEFAULT_ARTICLE_CONTENT)
  );
  scope.assertCurrent();
  const article = await insightAction(
    "compose",
    {
      nodeId,
      key: knowledgeMarkKey(mark),
      article: {
        title:
          (mark.kind === "chain" ? mark.missing?.text : mark.text)
            ?.replace(/^还缺[:：]\s*/, "")
            .trim() || mark.why.slice(0, 48),
        ...document,
        bannerBg: "",
        bannerPosition: "center",
        isTop: false,
        author: "",
        links: [],
        tags: [],
        isDelete: false,
        count: 0,
      },
      intent: [mark.text, mark.why].filter(Boolean).join("。"),
      groupName: actionText("materialGroup"),
      ...(draft ? { fromCardId: draft.cardId } : {}),
    },
    scope
  );
  if (!scope.isCurrent()) return article.id;
  if (draft) releasePatternCardDraft(draft.cardId);
  void queryClient.invalidateQueries({ queryKey: ["articles"] });
  await openEntity({ kind: "article", id: article.id }, { compose: true });
  if (draft && scope.isCurrent())
    void queryClient.invalidateQueries({ queryKey: ["cards", scope.databaseName] });
  return article.id;
}
