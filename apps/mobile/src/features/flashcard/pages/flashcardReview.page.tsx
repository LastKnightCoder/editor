// 复习页（overlay·全屏沉浸）。deckId=-1 表示全库队列。
// 返回手势由页面内 useBackHandler 消费（弹退出确认），不走 BottomSheet 内置拦截。

import { FlashcardReviewPage } from "../FlashcardReviewPage";
import { useAppContext } from "../../../app/AppContext";
import { toast } from "../../../components/toast";
import { flashcardTranslator } from "../i18n";
import { isFlashcardWebUrl, type FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";
import { openUrl as tauriOpenUrl } from "@tauri-apps/plugin-opener";
import {
  createPageSchema,
  definePage,
  paramNumber,
  paramBoolean,
  paramOptional,
  paramString,
  useNavigator,
  usePage,
} from "../../../router";

const reviewSchema = createPageSchema({
  deckId: paramNumber(),
  extraNew: paramOptional(paramNumber()),
  sessionId: paramOptional(paramString()),
  includeSubdecks: paramOptional(paramBoolean()),
});
type ReviewPageParams = typeof reviewSchema.type;

function FlashcardReviewScreen() {
  const { params } = usePage<ReviewPageParams>();
  const navigator = useNavigator();
  const app = useAppContext();

  const handleOpenSourceAnchor = (anchor: FlashcardSourceAnchor) => {
    const locationRequestId = String(Date.now());
    if (anchor.kind === "entity") {
      if (anchor.entityKind === "card") {
        navigator.push("contentDetail", {
          cardId: anchor.entityId,
          block: anchor.block,
          taskId: anchor.taskId,
          locationRequestId,
          contentTitle: anchor.title,
          contentType: "card",
        });
        return;
      }
      if (anchor.entityKind === "article") {
        navigator.push("articleEditor", {
          articleId: anchor.entityId,
          block: anchor.block,
          locationRequestId,
        });
        return;
      }
      if (anchor.entityKind === "project-item") {
        navigator.push("projectDocEditor", {
          itemId: anchor.entityId,
          block: anchor.block,
          locationRequestId,
          projectTitle: anchor.title,
        });
        return;
      }
    }
    if (anchor.kind === "web-url" && isFlashcardWebUrl(anchor.url)) {
      void tauriOpenUrl(anchor.url).catch(() => {
        toast({ type: "warning", text: flashcardTranslator.t("source.jumpFailed") });
      });
      return;
    }
    toast({ type: "info", text: flashcardTranslator.t("source.desktopHint") });
  };

  return (
    <FlashcardReviewPage
      deckId={params.deckId}
      extraNew={params.extraNew ?? 0}
      sessionId={params.sessionId}
      includeSubdecks={params.includeSubdecks ?? true}
      // 关闭请求都来自“已确认退出/已完成”：绕过拦截，否则 onConfirm→goBack 会被
      // 页面自身的 useBackHandler 吞掉，出现“点了退出却退不出”的死锁
      onRequestClose={() => navigator.goBackBypassed("ui")}
      onEditCard={card =>
        navigator.push("flashcardCardEdit", { deckId: card.deckId, cardId: card.id })
      }
      onOpenSourceAnchor={handleOpenSourceAnchor}
      onError={(error, fallback) => app.presentError(error, fallback)}
    />
  );
}

export default definePage({
  key: "flashcardReview",
  layer: "overlay",
  match: "params",
  getId: ({ deckId, sessionId, includeSubdecks }) =>
    sessionId ? `cs-${sessionId}` : `r${deckId}-${includeSubdecks !== false}`,
  params: reviewSchema.schema,
  component: FlashcardReviewScreen,
});
